import path from 'node:path'
import { msg } from './i18n.mjs'
import { createLocks, httpError, readJsonFile, writeJson } from './store.mjs'

const lock = createLocks()
const validBookId = /^[a-zA-Z0-9_-]{1,64}$/
const validOriginalId = /^[0-9a-f]{32}$/

function validLink(link, events) {
  const from = events.get(link?.from)
  const to = events.get(link?.to)
  return from && to && from.end <= to.start
}

function validMount(mount, events) {
  return typeof mount?.bookId === 'string' && validBookId.test(mount.bookId) &&
    (mount.afterEventId === '' || events.has(mount.afterEventId))
}

export function createRelationshipWorldbooks(store, originalBooks, originalGraph) {
  function configFile(bookId) {
    if (typeof bookId !== 'string' || !validOriginalId.test(bookId)) throw httpError(404, msg`找不到这份原作`)
    return path.join(store.dirs.root, 'original-books', bookId, 'relationship-worldbook.json')
  }

  async function existingMounts(mounts) {
    const existing = []
    for (const mount of mounts) {
      try {
        await store.getBook(mount.bookId)
        existing.push(mount)
      } catch (error) {
        if (error?.status !== 404) throw error
      }
    }
    return existing
  }

  async function load(bookId, file) {
    const index = await originalBooks.indexSections(bookId)
    const [timeline, config] = await Promise.all([
      originalGraph.cachedTimeline(bookId, index),
      readJsonFile(file, null),
    ])
    return {
      bookId, bookName: index.book.name,
      revision: Number.isSafeInteger(config?.revision) && config.revision >= 0 ? config.revision : 0,
      ...timeline,
      links: Array.isArray(config?.links) ? config.links : [],
      mounts: Array.isArray(config?.mounts) ? config.mounts : [],
    }
  }

  return {
    async read(bookId) {
      const value = await load(bookId, configFile(bookId))
      const events = new Map(value.events.map(event => [event.id, event]))
      return {
        ...value,
        links: value.links.filter(link => validLink(link, events)),
        mounts: await existingMounts(value.mounts.filter(mount => validMount(mount, events))),
      }
    },

    async save(bookId, input) {
      const file = configFile(bookId)
      return lock(file, async () => {
        const value = await load(bookId, file)
        if (input?.revision !== value.revision) {
          throw httpError(409, msg`关系世界书已更新，请重新加载后再保存。`, {
            code: 'STALE_RELATIONSHIP_WORLDBOOK', revision: value.revision,
          })
        }
        const { links, mounts } = input
        if (!Array.isArray(links) || !Array.isArray(mounts)) {
          throw httpError(400, msg`请提交完整的事件关系和普通世界书设置。`)
        }
        const events = new Map(value.events.map(event => [event.id, event]))
        const linkKeys = new Set()
        const cleanedLinks = links.map(link => {
          if (!validLink(link, events)) throw httpError(400, msg`事件关系必须连接两个已分析的事件，并指向之后发生的事件。`)
          const { from, to } = link
          const key = from + ':' + to
          if (linkKeys.has(key)) throw httpError(400, msg`同一条事件关系只能添加一次。`)
          linkKeys.add(key)
          return { from, to }
        })
        const bookIds = new Set()
        const cleanedMounts = mounts.map(mount => {
          if (!validMount(mount, events)) throw httpError(400, msg`请选择有效的普通世界书和已分析的事件。`)
          const { bookId, afterEventId } = mount
          if (bookIds.has(bookId)) throw httpError(400, msg`同一本普通世界书只能添加一次。`)
          bookIds.add(bookId)
          return { bookId, afterEventId }
        })
        if ((await existingMounts(cleanedMounts)).length !== cleanedMounts.length) {
          throw httpError(400, msg`选择的普通世界书已经不存在，请重新选择。`)
        }
        const config = { revision: value.revision + 1, links: cleanedLinks, mounts: cleanedMounts }
        await writeJson(file, config)
        return { ...value, ...config }
      })
    },
  }
}
