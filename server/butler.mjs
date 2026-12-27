// Global AI Butler ("全局 AI 管家"): system manual Q&A, live workspace diagnostics,
// and interactive Action Proposal Preview Cards (`butler-action`) with 1-click apply.
import { BASIC_ID, builtinKey, builtinOptions } from '../web/shared/basic.js'
import { cardSummary, cleanDefaultCast, cleanGroup, organizeCard } from './cards.mjs'
import { activePath, chatSummary } from './chats.mjs'
import { httpError } from './store.mjs'
import { bookCounts, editBook, emptyBook } from './worldbook.mjs'

const ACTION_TYPES = new Set([
  'update_settings',
  'batch_group_actors',
  'upsert_actor',
  'upsert_worldbook_entry',
  'update_card',
  'open_ui',
])

const OPEN_UI_TARGETS = new Set([
  'settings',
  'presets',
  'usage',
  'forge',
  'actors',
  'cards',
  'books',
  'group_chat',
])

const BASIC_OPTION_KEYS = new Set([
  'person',
  'style',
  'pace',
  'impersonation',
  'knowledge',
  'selfCheck',
  'themes',
  'jailbreak',
  'intimacy',
  'choices',
  'timeBox',
  'statusBar',
  'lengthMin',
  'lengthMax',
])

const TOP_SETTING_KEYS = new Set([
  'language',
  'uiLanguage',
  'replyLength',
  'showReasoning',
  'autoFillUpdate',
  'statePresent',
  'replyToTop',
  'scanDepth',
  'reinjectAfter',
  'stateRefreshEvery',
  'dynamicStrip',
  'model',
  'effort',
  'thinking',
])

/** Extract fenced ```butler-action ... ``` JSON blocks from assistant reply text. */
export function extractButlerActions(text) {
  const source = String(text ?? '')
  const actions = []
  const re = /```butler-action\s*([\s\S]*?)```/gi
  for (const match of source.matchAll(re)) {
    const raw = match[1].trim()
    if (!raw) continue
    try {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && ACTION_TYPES.has(parsed.type)) {
        actions.push(parsed)
      }
    } catch {}
  }
  return actions
}

/** Format an action object as a fenced ```butler-action block. */
export function formatButlerActionBlock(action) {
  return `\`\`\`butler-action\n${JSON.stringify(action, null, 2)}\n\`\`\``
}

/** Collect a concise, token-efficient live summary of the workspace. */
export async function summarizeWorkspace(store, contextSnapshot = {}) {
  const [settings, providers, actors, cards, books] = await Promise.all([
    store.getSettings(),
    store.getProviders(),
    store.actors.list(),
    store.listCards(),
    store.listBooks(),
  ])
  const basic = builtinOptions(settings, BASIC_ID)
  const activeCardId = typeof contextSnapshot?.cardId === 'string' ? contextSnapshot.cardId : ''
  const activeChatId = typeof contextSnapshot?.chatId === 'string' ? contextSnapshot.chatId : ''
  const activeCard = activeCardId && activeCardId !== 'direct'
    ? cards.find(c => c.id === activeCardId) ?? (await store.getCard(activeCardId).catch(() => null))
    : null
  const activeChat = activeChatId ? await store.getChat(activeChatId).catch(() => null) : null

  return {
    settings: {
      model: settings.model || '',
      language: settings.language || '简体中文',
      uiLanguage: settings.uiLanguage || 'auto',
      replyLength: Number(settings.replyLength) || 0,
      lengthMin: Number(basic.lengthMin) || 0,
      lengthMax: Number(basic.lengthMax) || 0,
      style: basic.style || 'natural',
      pace: basic.pace || 'natural',
      choices: basic.choices || 'four',
      timeBox: basic.timeBox || 'on',
      statusBar: basic.statusBar || 'auto',
      showReasoning: Boolean(settings.showReasoning),
      memoryEnabled: Boolean(settings.memory?.enabled),
      providerCount: providers.length,
      providerNames: providers.map(p => p.name || p.id),
    },
    actors: actors.map(a => ({
      id: a.id,
      name: a.name,
      kind: a.kind,
      role: a.kind,
      group: a.group || '',
      summary: a.summary || '',
      hasCoc7: Boolean(a.sheets?.coc7),
      hasNative: Boolean(a.sheets?.native),
      chronicleCount: (a.chronicle ?? []).length,
    })),
    cards: cards.map(c => ({
      id: c.id,
      name: c.name,
      group: c.group || '',
      worldbookIds: c.worldbookIds ?? [],
      defaultCast: c.defaultCast ?? null,
      bookEntriesCount: (c.book?.entries ?? []).length,
    })),
    worldbooks: books.map(b => ({
      id: b.id,
      name: b.name,
      ...bookCounts(b),
      global: (settings.globalBookIds ?? []).includes(b.id),
    })),
    activeContext: {
      activeTab: contextSnapshot?.activeTab || 'stories',
      actorId: contextSnapshot?.actorId || '',
      card: activeCard ? {
        id: activeCard.id,
        name: activeCard.name,
        group: activeCard.group || '',
        worldbookIds: activeCard.worldbookIds ?? [],
        defaultCast: activeCard.defaultCast ?? null,
      } : null,
      chat: activeChat ? {
        id: activeChat.id,
        cardId: activeChat.cardId,
        title: activeChat.title,
        isActorChat: Boolean(activeChat.isActorChat),
        playerActorId: activeChat.playerActorId || '',
        actorIds: activeChat.actorIds ?? [],
        extraBookIds: activeChat.extraBookIds ?? [],
        turns: activePath(activeChat).filter(n => n.role === 'user').length,
      } : null,
    },
  }
}

/** Build the system prompt with CicaTavern manual + live workspace state + action proposal protocol. */
export function buildButlerSystemPrompt(live) {
  const actorLines = live.actors.length
    ? live.actors.slice(0, 30).map(a => `- [${a.id}] ${a.name} (${a.kind === 'pc' ? 'PC/我的角色' : 'NPC'}${a.group ? ` · 分组:${a.group}` : ' · 未分组'})${a.summary ? `：${a.summary}` : ''}`).join('\n')
    : '（当前暂无独立人物卡）'
  const cardLines = live.cards.length
    ? live.cards.slice(0, 25).map(c => `- [${c.id}] ${c.name}${c.group ? ` (分组:${c.group})` : ''} | 挂载世界书:${c.worldbookIds.length}本 | 默认班底:${c.defaultCast ? `PC=${c.defaultCast.playerActorId || '默认'}, NPC=${(c.defaultCast.actorIds ?? []).length}人` : '未设'}`).join('\n')
    : '（当前暂无故事卡）'
  const bookLines = live.worldbooks.length
    ? live.worldbooks.slice(0, 25).map(b => `- [${b.id}] ${b.name} (${b.entries}条${b.global ? ' · 全局挂载' : ''})`).join('\n')
    : '（当前暂无独立世界书）'
  const s = live.settings
  const lengthDesc = (s.lengthMin || s.lengthMax)
    ? `基础预设正文字数区间 ${s.lengthMin || 0}~${s.lengthMax || '不限'} 字`
    : (s.replyLength ? `目标回复字数 ${s.replyLength} 字` : '未限制每轮字数（默认自由长度）')

  return [
    '你是 CicaTavern 的「全局 AI 管家」。你的职责是：',
    '1. 解答用户关于 CicaTavern 系统功能的任何疑问；',
    '2. 结合当前实时工作区摘要，帮用户诊断设置、人物卡、故事卡与世界书状态；',
    '3. 当用户希望修改设置、整理/创建/修改人物卡、新增/修改世界书词条、修改故事卡绑定或打开特定面板时，先用简洁清晰的中文说明方案，并在回复末尾输出一个或多个 ```butler-action JSON 代码块，供用户在气泡内的「修改预览卡片」上一键确认应用。',
    '',
    '## 一、CicaTavern 核心功能手册',
    '1. **故事卡 (Story Cards) vs 独立人物卡 (Actors)**：',
    '   - 左栏「故事」页管理舞台与剧本（支持导入 SillyTavern PNG/JSON 或点「创建故事」与向导聊出新剧本）；',
    '   - 左栏「人物」页管理跨故事复用的独立角色，分为 `pc`（我的角色/玩家主角）和 `npc`（参演人物）；',
    '   - 开新故事对话时会自动弹出「组队选角」，游戏中途也可随时点顶栏「本局设定」增删参演 NPC、切换主角 PC 或临时挂载世界书，并可勾选「同时存为该剧本卡默认班底」。',
    '2. **跨故事记忆与「冒险结算」**：',
    '   - 在任意故事对话顶栏点「冒险结算」，系统会提炼本场参演人物的经历日志（写入 `chronicle`）、CoC7/原生RPG 属性与物品变化、对玩家的关系印象更新，以及「世界书事件写回」（将既定事实沉淀为世界书词条）。',
    '3. **1v1 人物私聊 与 跨故事自由群聊**：',
    '   - 在左栏「人物」页点任意人物右侧的 `💬` 可直接开启 1v1 跨故事私聊；',
    '   - 点「人物」页工具栏的「群聊」按钮可挑选多位人物 + 独立世界书 + 自定义场景，无需故事卡即可开启多角色自由群聊。',
    '4. **世界书 (Worldbooks)**：',
    '   - 支持卡片内嵌世界书与独立世界书库（左栏「世界书」按钮打开）；条目支持关键词触发或常驻（constant），可挂载到单张故事卡、设为全局挂载，或在「本局设定」中本局临时挂载。',
    '5. **预设与字数控制**：',
    '   - 内置「基础预设」与「视觉小说预设」可设置文风（style）、叙事节奏（pace）、行动选项（choices）、时间地点栏（timeBox）以及每轮正文字数区间（`lengthMin` ~ `lengthMax`）或全局 `replyLength`。',
    '6. **游戏规则与视觉小说**：',
    '   - 支持 CoC7（克苏鲁的呼唤 d100 检定与调查员卡）、原生 RPG（境界、技能、装备、遭遇战）以及顶栏一键切换「视觉小说」模式（立绘、表情差分、背景图与语音朗读）。',
    '',
    '## 二、当前工作区实时摘要',
    `- 模型与供应商：已配置 ${s.providerCount} 个供应商（${s.providerNames.join('、') || '暂无'}），当前默认模型=${s.model || '未选择'}`,
    `- 语言与字数：叙事语言=${s.language} | ${lengthDesc} | 文风=${s.style} | 节奏=${s.pace} | 行动选项=${s.choices}`,
    `- 长期记忆（记忆簿）：${s.memoryEnabled ? '已开启' : '未开启'}`,
    `- 当前停留状态：左栏页签=${live.activeContext.activeTab}${live.activeContext.card ? ` | 当前故事卡=[${live.activeContext.card.id}] ${live.activeContext.card.name}` : ''}${live.activeContext.chat ? ` | 当前对话=[${live.activeContext.chat.id}] ${live.activeContext.chat.title}（已进行 ${live.activeContext.chat.turns} 轮）` : ''}`,
    `- 独立人物列表（共 ${live.actors.length} 位）：\n${actorLines}`,
    `- 故事卡列表（共 ${live.cards.length} 张）：\n${cardLines}`,
    `- 独立世界书列表（共 ${live.worldbooks.length} 本）：\n${bookLines}`,
    '',
    '## 三、修改预览卡片协议（butler-action）',
    '当用户要求执行修改或跳转操作时，不要声称「已经改好了」，而是说明拟议改动并输出 ```butler-action 代码块（内部必须是合法 JSON）：',
    '1. 修改系统设置或字数 (`update_settings`)：',
    '   `{"type":"update_settings","title":"调整每轮正文字数","summary":"将基础预设每轮字数设为 300~600 字","changes":{"lengthMin":300,"lengthMax":600},"before":{"lengthMin":0,"lengthMax":0},"after":{"lengthMin":300,"lengthMax":600}}`',
    '2. 批量整理人物分组 (`batch_group_actors`)：',
    '   `{"type":"batch_group_actors","title":"批量归入分组","summary":"将 2 位人物移入「调查团」分组","ids":["actor_1","actor_2"],"group":"调查团"}`（或重命名分组：`{"type":"batch_group_actors","title":"重命名人物分组","summary":"...","fromGroup":"旧组名","toGroup":"新组名"}`）',
    '3. 新建或更新人物卡 (`upsert_actor`)：',
    '   `{"type":"upsert_actor","title":"新建人物卡：苏晚","summary":"创建 NPC 人物卡并归入「档案室」分组","actor":{"name":"苏晚","kind":"npc","group":"档案室","summary":"古籍修复师","appearance":"亚麻长裙与圆框眼镜","personality":"温和专注","background":"常年整理残卷","speechStyle":"轻声细语"}}`（若修改已有人物则带上 `"id":"..."`）',
    '4. 新增或修改世界书词条 (`upsert_worldbook_entry`)：',
    '   `{"type":"upsert_worldbook_entry","title":"写入世界书词条：旧港宵禁令","summary":"在世界书中新增关键词触发词条","bookId":"已有bookId或__new__","bookName":"可选新书名","entry":{"comment":"旧港宵禁令","keys":["宵禁","巡夜"],"content":"每晚子时后旧港区禁止通行。","constant":false,"enabled":true}}`',
    '5. 更新故事卡挂载或默认班底 (`update_card`)：',
    '   `{"type":"update_card","title":"更新故事卡设定","summary":"挂载世界书并设置默认参演人物","cardId":"故事卡ID","patch":{"group":"悬疑","worldbookIds":["book_1"],"defaultCast":{"playerActorId":"pc_1","actorIds":["npc_1"]}}}`',
    '6. 快捷打开系统窗口 (`open_ui`)：',
    '   `{"type":"open_ui","title":"打开设置面板","summary":"前往配置模型供应商与全局选项","target":"settings"}`（target 可选：`settings` | `presets` | `usage` | `forge` | `actors` | `cards` | `books` | `group_chat`）',
  ].join('\n')
}

/**
 * Deterministic smart responder & action generator.
 * Used when no model provider is configured, or to guarantee actionable preview cards
 * when the user asks to inspect/change settings, actors, worldbooks, or cards.
 */
export function buildFallbackButlerReply(userText, live) {
  const q = String(userText ?? '').trim()
  const s = live.settings

  // 1. Adjust reply length / word count
  if (/字数|长度|写长|写短|多少字|length/i.test(q)) {
    const nums = [...q.matchAll(/\b(\d{2,5})\b/g)].map(m => Math.min(20000, Math.max(50, Number(m[1]))))
    let nextMin = 300
    let nextMax = 600
    if (nums.length >= 2) {
      nextMin = Math.min(nums[0], nums[1])
      nextMax = Math.max(nums[0], nums[1])
    } else if (nums.length === 1) {
      if (/最少|至少|下限|以上/.test(q)) {
        nextMin = nums[0]
        nextMax = Math.max(nums[0] + 300, s.lengthMax || 0)
      } else if (/最多|上限|以内|不超过/.test(q)) {
        nextMin = Math.min(s.lengthMin || 200, nums[0])
        nextMax = nums[0]
      } else {
        nextMin = Math.max(100, nums[0] - 100)
        nextMax = nums[0] + 150
      }
    }
    const action = {
      type: 'update_settings',
      title: `调整每轮正文字数为 ${nextMin}~${nextMax} 字`,
      summary: `将内置基础预设的每轮回复字数区间从 ${s.lengthMin || 0}~${s.lengthMax || '不限'} 字更新为 ${nextMin}~${nextMax} 字（下一轮回复立即生效，不破坏上下文缓存）。`,
      changes: { lengthMin: nextMin, lengthMax: nextMax },
      before: { lengthMin: s.lengthMin || 0, lengthMax: s.lengthMax || 0 },
      after: { lengthMin: nextMin, lengthMax: nextMax },
    }
    return [
      `当前基础预设的每轮正文字数为 **${s.lengthMin || 0} ~ ${s.lengthMax || '不限'} 字**${s.replyLength ? `（全局目标字数：${s.replyLength} 字）` : ''}。`,
      '',
      `我已为你准备好将每轮正文字数调整为 **${nextMin} ~ ${nextMax} 字** 的修改预览卡片，点击下方「确认应用」即可生效：`,
      '',
      formatButlerActionBlock(action),
    ].join('\n')
  }

  // 2. Batch group actors / organize actors
  if (/分组|归组|整理人物|批量分组|group/i.test(q)) {
    const quoted = [...q.matchAll(/[「『"“]([^」』"”]{1,24})[」』"”]/g)].map(m => m[1].trim()).filter(Boolean)
    const targetGroup = quoted.at(-1) || '核心班底'
    const ungrouped = live.actors.filter(a => !a.group)
    const targets = ungrouped.length ? ungrouped : live.actors
    const ids = targets.map(a => a.id)
    if (!live.actors.length) {
      const createAction = {
        type: 'upsert_actor',
        title: `新建示例人物并归入「${targetGroup}」`,
        summary: `当前人物库为空，为你创建一位初始 NPC 并直接归入「${targetGroup}」分组。`,
        actor: {
          name: '顾清寒',
          kind: 'npc',
          group: targetGroup,
          summary: '随行调查顾问与秘术学者',
          appearance: '银边眼镜与深蓝风衣',
          personality: '冷静克制、重实证',
        },
      }
      return [
        '当前左栏「人物」库里还没有人物卡。',
        '',
        `我可以先帮你创建一位示例人物并归入 **「${targetGroup}」** 分组，或者你可以直接在左栏点「人物 → + 新建」：`,
        '',
        formatButlerActionBlock(createAction),
      ].join('\n')
    }
    const action = {
      type: 'batch_group_actors',
      title: `将 ${ids.length} 位人物归入「${targetGroup}」分组`,
      summary: `把 ${targets.map(a => a.name).slice(0, 6).join('、')}${targets.length > 6 ? ' 等' : ''} 批量归入「${targetGroup}」分组。`,
      ids,
      group: targetGroup,
      before: Object.fromEntries(targets.slice(0, 6).map(a => [a.name, a.group || '未分组'])),
      after: Object.fromEntries(targets.slice(0, 6).map(a => [a.name, targetGroup])),
    }
    return [
      `当前共有 **${live.actors.length}** 位人物（其中未分组 **${ungrouped.length}** 位）。`,
      '',
      `我为你生成了批量分组预览卡片，确认后会将 ${targets.map(a => `「${a.name}」`).slice(0, 5).join('、')} 归入 **「${targetGroup}」** 分组：`,
      '',
      formatButlerActionBlock(action),
    ].join('\n')
  }

  // 3. Create or update actor
  if (/(?:新建|创建|添加|生成|修改|更新).*(?:人物|角色|NPC|主角|PC)|upsert_actor/i.test(q)) {
    const isPc = /主角|PC|我的角色/i.test(q)
    const quoted = [...q.matchAll(/[「『"“]([^」』"”]{1,24})[」』"”]/g)].map(m => m[1].trim()).filter(Boolean)
    const nameMatch = /(?:名叫|叫|名为|人物|角色|NPC|PC)[:：\s]*([\u4e00-\u9fa5A-Za-z0-9_]{2,16})/.exec(q)
    const name = quoted[0] || nameMatch?.[1] || (isPc ? '沈砚' : '林小雨')
    const existing = live.actors.find(a => a.name === name)
    const group = quoted[1] || existing?.group || ''
    const action = {
      type: 'upsert_actor',
      title: existing ? `更新人物卡：${name}` : `新建${isPc ? '主角 (PC)' : '人物 (NPC)'}：${name}`,
      summary: existing
        ? `更新人物「${name}」的定位与性格设定。`
        : `在独立人物库中创建${isPc ? '我的角色 (PC)' : '参演 NPC'}「${name}」${group ? `（分组：${group}）` : ''}。`,
      actor: {
        ...(existing ? { id: existing.id } : {}),
        name,
        kind: isPc ? 'pc' : 'npc',
        group,
        summary: existing?.summary || (isPc ? '冷静敏锐的调查者' : '知晓旧闻的神秘同行者'),
        personality: existing?.personality || '沉稳内敛，观察细致',
      },
      before: existing ? { name: existing.name, kind: existing.kind, group: existing.group || '未分组', summary: existing.summary } : null,
      after: { name, kind: isPc ? 'pc' : 'npc', group: group || '未分组', summary: existing?.summary || (isPc ? '冷静敏锐的调查者' : '知晓旧闻的神秘同行者') },
    }
    return [
      `好的，我已为你准备好 **${action.title}** 的预览卡片，确认后将直接写入左栏「人物」库：`,
      '',
      formatButlerActionBlock(action),
    ].join('\n')
  }

  // 4. Worldbook entry creation / update
  if (/世界书|词条|设定集|lore|worldbook/i.test(q) && /加|增|写|改|建|entry|条/i.test(q)) {
    const targetBook = live.worldbooks[0] ?? null
    const quoted = [...q.matchAll(/[「『"“]([^」』"”]{1,30})[」』"”]/g)].map(m => m[1].trim()).filter(Boolean)
    const comment = quoted[0] || '管家补充设定词条'
    const key = quoted[1] || comment.slice(0, 6)
    const action = {
      type: 'upsert_worldbook_entry',
      title: `写入世界书词条：「${comment}」`,
      summary: targetBook
        ? `向世界书「${targetBook.name}」新增词条「${comment}」（触发词：${key}）。`
        : `新建独立世界书并写入词条「${comment}」（触发词：${key}）。`,
      bookId: targetBook ? targetBook.id : '__new__',
      bookName: targetBook ? targetBook.name : '管家设定集',
      entry: {
        comment,
        keys: [key],
        content: `${comment}：由全局 AI 管家协助整理的背景设定条目。`,
        constant: false,
        enabled: true,
      },
      before: { book: targetBook ? `${targetBook.name}（${targetBook.entries} 条）` : '尚未创建世界书' },
      after: { book: targetBook ? `${targetBook.name}（+1 条：${comment}）` : `新建「管家设定集」（+1 条：${comment}）` },
    }
    return [
      `我已为你生成世界书词条写入预览卡片，确认后将写入 **${targetBook ? targetBook.name : '新建世界书「管家设定集」'}**：`,
      '',
      formatButlerActionBlock(action),
    ].join('\n')
  }

  // 5. Story card update / binding
  if ((/故事卡|角色卡|剧本|挂载|班底|绑定/.test(q) && /改|设|挂|绑|分/.test(q)) && (live.activeContext.card || live.cards.length)) {
    const card = live.activeContext.card || live.cards[0]
    const bookIds = live.worldbooks.length ? [...new Set([...(card.worldbookIds ?? []), live.worldbooks[0].id])] : (card.worldbookIds ?? [])
    const pc = live.actors.find(a => a.kind === 'pc')
    const npcs = live.actors.filter(a => a.kind === 'npc').slice(0, 2)
    const defaultCast = {
      playerActorId: pc?.id || card.defaultCast?.playerActorId || '',
      actorIds: npcs.length ? npcs.map(a => a.id) : (card.defaultCast?.actorIds ?? []),
    }
    const action = {
      type: 'update_card',
      title: `更新故事卡「${card.name}」绑定`,
      summary: `为故事卡「${card.name}」同步挂载世界书（${bookIds.length} 本）与默认参演班底。`,
      cardId: card.id,
      patch: {
        worldbookIds: bookIds,
        defaultCast,
      },
      before: {
        worldbookCount: (card.worldbookIds ?? []).length,
        defaultCast: card.defaultCast ? `PC:${card.defaultCast.playerActorId || '无'}, NPC:${(card.defaultCast.actorIds ?? []).length}人` : '未设置',
      },
      after: {
        worldbookCount: bookIds.length,
        defaultCast: `PC:${defaultCast.playerActorId || '无'}, NPC:${defaultCast.actorIds.length}人`,
      },
    }
    return [
      `针对故事卡 **「${card.name}」**，我整理了一份世界书与默认参演班底绑定预览卡片：`,
      '',
      formatButlerActionBlock(action),
    ].join('\n')
  }

  // 6. How Actors & Stories work together (System Manual Q&A)
  if (/人物.*故事|故事.*人物|怎么配合|怎么玩|用法|区别|介绍|群聊|结算/i.test(q)) {
    return [
      '在 **CicaTavern** 中，「故事卡」与「独立人物卡」采用**舞台与演员解耦**的设计：',
      '',
      '1. **故事卡（左栏「故事」页）**：负责提供世界舞台、开场情境与专属规则（如 CoC7 模组或 RPG 副本）。',
      '2. **独立人物卡（左栏「人物」页）**：',
      '   - **我的角色 (PC)**：你扮演的主角，拥有跨故事保留的属性面板与经历。',
      '   - **参演人物 (NPC)**：可带入任意故事的伙伴或对手，拥有独立外貌、性格、立绘与对你的关系印象。',
      '3. **四种核心配合方式**：',
      '   - **开局组队选角**：在故事卡下点「新对话」，可直接勾选本局参演的 PC、NPC 与附加世界书。',
      '   - **局内随时调整**：故事进行中点顶栏 **「本局设定」**，可中途拉人入场、换主角或加挂世界书，还能一键存为该剧本卡的默认班底。',
      '   - **剧终冒险结算**：点顶栏 **「冒险结算」**，AI 会自动总结参演人物的经历写回人物卡 `chronicle`，并将重要剧情变化沉淀为世界书词条。',
      '   - **跨故事私聊与自由群聊**：在左栏「人物」页点 `💬` 可与任意角色 1v1 私聊；点 **「群聊」** 可把不同故事的人物拉进同一间茶馆自由互动！',
      '',
      formatButlerActionBlock({
        type: 'open_ui',
        title: '切换到左栏「人物」页查看阵容',
        summary: '打开独立人物名册，体验新建人物、批量分组或发起自由群聊。',
        target: 'actors',
      }),
    ].join('\n')
  }

  // 7. Default: Inspect current settings / live workspace diagnostic
  const providerStatus = s.providerCount > 0
    ? `已接入 **${s.providerCount}** 个供应商（${s.providerNames.join('、')}），默认模型为 \`${s.model || '未指定'}\``
    : '尚未配置模型供应商（可在「设置 → 模型 → 供应商」中添加 API Key）'
  const pcCount = live.actors.filter(a => a.kind === 'pc').length
  const npcCount = live.actors.filter(a => a.kind !== 'pc').length
  const lengthStatus = (s.lengthMin || s.lengthMax)
    ? `${s.lengthMin || 0} ~ ${s.lengthMax || '不限'} 字`
    : (s.replyLength ? `目标 ${s.replyLength} 字` : '未限制（默认自然长度）')

  const diagnosticAction = s.providerCount === 0
    ? {
        type: 'open_ui',
        title: '打开「设置」配置模型与全局选项',
        summary: '当前尚未接入外部 API 供应商，点击打开设置窗口配置模型连接。',
        target: 'settings',
      }
    : {
        type: 'update_settings',
        title: '优化每轮正文字数为 300~600 字',
        summary: `当前正文字数为「${lengthStatus}」，可一键设为兼顾细节与阅读节奏的 300~600 字区间。`,
        changes: { lengthMin: 300, lengthMax: 600 },
        before: { lengthMin: s.lengthMin || 0, lengthMax: s.lengthMax || 0 },
        after: { lengthMin: 300, lengthMax: 600 },
      }

  return [
    '### ✦ 当前工作区诊断报告',
    `- **模型与连接**：${providerStatus}`,
    `- **叙事语言与字数**：${s.language} ｜ 每轮正文字数：**${lengthStatus}** ｜ 文风：\`${s.style}\` ｜ 行动选项：\`${s.choices === 'four' ? '按场景，可主动查看' : '关闭'}\``,
    `- **故事卡储备**：共 **${live.cards.length}** 张故事卡${live.activeContext.card ? `（当前选中：「${live.activeContext.card.name}」）` : ''}`,
    `- **独立人物阵容**：共 **${live.actors.length}** 位（主角 PC **${pcCount}** 位 · NPC **${npcCount}** 位）`,
    `- **世界书库**：共 **${live.worldbooks.length}** 本独立世界书`,
    '',
    '你可以直接对我说：',
    '- *「把每轮回复字数改成 400 到 700 字」*',
    '- *「帮我把未分组的人物整理到『调查团』分组」*',
    '- *「新建一个叫『苏晚』的古籍修复师 NPC」*',
    '- *「往世界书里加一条『旧港宵禁令』词条」*',
    '',
    formatButlerActionBlock(diagnosticAction),
  ].join('\n')
}

/** Validate and execute a single confirmed `butler-action` against `store`. */
export async function applyButlerAction(store, rawAction) {
  const action = rawAction && typeof rawAction === 'object' ? rawAction : null
  if (!action || !ACTION_TYPES.has(action.type)) {
    throw httpError(400, '不支持的管家操作类型')
  }

  switch (action.type) {
    case 'update_settings': {
      const changes = action.changes && typeof action.changes === 'object' ? action.changes : {}
      const current = await store.getSettings()
      const currentBasic = builtinOptions(current, BASIC_ID)
      const topPatch = {}
      const basicPatch = { ...currentBasic }
      let touchedBasic = false

      for (const [k, v] of Object.entries(changes)) {
        if (k === 'basic' && v && typeof v === 'object') {
          Object.assign(basicPatch, v)
          touchedBasic = true
          continue
        }
        if (BASIC_OPTION_KEYS.has(k)) {
          basicPatch[k] = v
          touchedBasic = true
        }
        if (TOP_SETTING_KEYS.has(k)) {
          topPatch[k] = v
        }
      }
      if (touchedBasic) {
        topPatch[builtinKey(BASIC_ID)] = basicPatch
      }
      const saved = await store.saveSettings(topPatch)
      return {
        ok: true,
        type: 'update_settings',
        result: { settings: saved },
        invalidated: ['settings'],
      }
    }

    case 'batch_group_actors': {
      const res = await store.actors.batchGroup({
        ids: Array.isArray(action.ids) ? action.ids : [],
        group: typeof action.group === 'string' ? action.group : '',
        fromGroup: typeof action.fromGroup === 'string' ? action.fromGroup : undefined,
        toGroup: typeof action.toGroup === 'string' ? action.toGroup : '',
      })
      return {
        ok: true,
        type: 'batch_group_actors',
        result: res,
        invalidated: ['actors'],
      }
    }

    case 'upsert_actor': {
      const rawActor = action.actor && typeof action.actor === 'object' ? action.actor : {}
      const kind = rawActor.kind === 'pc' || rawActor.role === 'pc' ? 'pc' : 'npc'
      const payload = {
        ...rawActor,
        kind,
        ...(rawActor.background === undefined && typeof rawActor.scenario === 'string' ? { background: rawActor.scenario } : {}),
      }
      let targetId = typeof rawActor.id === 'string' && rawActor.id.trim() ? rawActor.id.trim() : null
      if (targetId) {
        const exists = await store.actors.get(targetId).catch(() => null)
        if (!exists) targetId = null
      }
      const saved = await store.actors.save(targetId, payload)
      return {
        ok: true,
        type: 'upsert_actor',
        result: { actor: saved },
        invalidated: ['actors'],
      }
    }

    case 'upsert_worldbook_entry': {
      const rawEntry = action.entry && typeof action.entry === 'object' ? action.entry : {}
      const requestedBookId = typeof action.bookId === 'string' ? action.bookId.trim() : '__new__'
      let book = null
      if (requestedBookId && requestedBookId !== '__new__') {
        book = await store.getBook(requestedBookId).catch(() => null)
      }
      if (!book) {
        const allBooks = await store.listBooks()
        if (requestedBookId !== '__new__' && allBooks.length) {
          book = allBooks[0]
        } else {
          book = emptyBook(typeof action.bookName === 'string' && action.bookName.trim() ? action.bookName.trim() : '管家设定集')
        }
      }
      const entryUid = rawEntry.uid ?? rawEntry.id
      const existingEntry = entryUid !== undefined
        ? book.entries.find(e => String(e.uid) === String(entryUid))
        : null
      let changedUid = null
      if (existingEntry) {
        editBook(book, {
          entries: [{
            uid: existingEntry.uid,
            comment: rawEntry.comment ?? existingEntry.comment,
            keys: rawEntry.keys ?? existingEntry.keys,
            content: rawEntry.content ?? existingEntry.content,
            constant: typeof rawEntry.constant === 'boolean' ? rawEntry.constant : existingEntry.constant,
            enabled: typeof rawEntry.enabled === 'boolean' ? rawEntry.enabled : existingEntry.enabled,
          }],
        })
        changedUid = existingEntry.uid
      } else {
        const { added } = editBook(book, {
          add: {
            comment: String(rawEntry.comment ?? '新词条').trim(),
            keys: Array.isArray(rawEntry.keys) ? rawEntry.keys : (typeof rawEntry.keys === 'string' ? rawEntry.keys.split(/[,，、]+/) : []),
            content: String(rawEntry.content ?? '').trim(),
            constant: Boolean(rawEntry.constant),
            enabled: rawEntry.enabled !== false,
          },
        })
        changedUid = added
      }
      await store.saveBook(book)
      return {
        ok: true,
        type: 'upsert_worldbook_entry',
        result: {
          book: { id: book.id, name: book.name, ...bookCounts(book) },
          entryUid: changedUid,
        },
        invalidated: ['worldbooks'],
      }
    }

    case 'update_card': {
      const cardId = typeof action.cardId === 'string' ? action.cardId.trim() : ''
      if (!cardId || cardId === 'direct') throw httpError(400, '请指定有效的故事卡 ID')
      const card = await store.getCard(cardId)
      const patch = action.patch && typeof action.patch === 'object' ? action.patch : {}

      if (typeof patch.name === 'string' && patch.name.trim()) {
        card.name = patch.name.trim().slice(0, 120)
      }
      if (patch.group !== undefined || patch.archived !== undefined || patch.pinned !== undefined || patch.favorite !== undefined) {
        organizeCard(card, {
          group: patch.group !== undefined ? cleanGroup(patch.group) : undefined,
          archived: patch.archived,
          pinned: patch.pinned,
          favorite: patch.favorite,
        })
      }
      const wbList = patch.worldbookIds ?? patch.worldbooks
      if (Array.isArray(wbList)) {
        card.worldbookIds = [...new Set(wbList.map(x => String(x ?? '').trim()).filter(Boolean))]
      }
      if (patch.defaultCast !== undefined || patch.playerActorId !== undefined || patch.actorIds !== undefined) {
        const rawCast = patch.defaultCast && typeof patch.defaultCast === 'object'
          ? patch.defaultCast
          : {
              playerActorId: patch.playerActorId ?? card.defaultCast?.playerActorId ?? '',
              actorIds: patch.actorIds ?? card.defaultCast?.actorIds ?? [],
            }
        const cleaned = cleanDefaultCast(rawCast)
        if (cleaned) card.defaultCast = cleaned
        else delete card.defaultCast
      }
      if (typeof patch.scenario === 'string') card.scenario = patch.scenario
      if (typeof patch.description === 'string') card.description = patch.description

      await store.saveCard(card)
      return {
        ok: true,
        type: 'update_card',
        result: { card: cardSummary(card) },
        invalidated: ['cards'],
      }
    }

    case 'open_ui': {
      const target = String(action.target ?? 'settings').trim()
      if (!OPEN_UI_TARGETS.has(target)) throw httpError(400, '未知的界面跳转目标')
      return {
        ok: true,
        type: 'open_ui',
        result: { target },
        invalidated: [],
      }
    }
  }
}

export function createButler(store, engine) {
  return {
    async status(contextSnapshot = {}) {
      const live = await summarizeWorkspace(store, contextSnapshot)
      return { live }
    },

    async ask(body = {}) {
      const messages = Array.isArray(body?.messages)
        ? body.messages
            .filter(m => (m?.role === 'user' || m?.role === 'assistant') && typeof m?.content === 'string' && m.content.trim())
            .slice(-16)
            .map(m => ({ role: m.role, content: m.content.trim().slice(0, 4000) }))
        : []
      const lastUser = [...messages].reverse().find(m => m.role === 'user')?.content || String(body?.prompt ?? '').trim()
      if (!lastUser) throw httpError(400, '请输入想问管家的问题或指令')

      const contextSnapshot = body?.contextSnapshot && typeof body.contextSnapshot === 'object' ? body.contextSnapshot : {}
      const live = await summarizeWorkspace(store, contextSnapshot)
      const system = buildButlerSystemPrompt(live)

      let reply = ''
      let usedModel = false
      if (body?.offline !== true) {
        try {
          const llmReply = await engine.askHelper(null, {
            system,
            messages: messages.length ? messages : [{ role: 'user', content: lastUser }],
          })
          if (typeof llmReply === 'string' && llmReply.trim()) {
            reply = llmReply.trim()
            usedModel = true
          }
        } catch {
          // Graceful fallback to deterministic local butler when no provider is configured or reachable.
        }
      }

      if (!reply) {
        reply = buildFallbackButlerReply(lastUser, live)
      } else if (!extractButlerActions(reply).length && /(?:字数|分组|整理人物|新建人物|创建人物|世界书词条|绑定|挂载)/.test(lastUser)) {
        // Ensure explicit modification requests always include an interactive preview card even if the LLM forgot the fence.
        const fallbackActions = extractButlerActions(buildFallbackButlerReply(lastUser, live))
        if (fallbackActions.length) {
          reply = `${reply}\n\n${fallbackActions.map(formatButlerActionBlock).join('\n\n')}`
        }
      }

      const actions = extractButlerActions(reply)
      return {
        reply,
        actions,
        usedModel,
        liveSummary: {
          providerCount: live.settings.providerCount,
          model: live.settings.model,
          actorCount: live.actors.length,
          cardCount: live.cards.length,
          worldbookCount: live.worldbooks.length,
        },
      }
    },

    async apply(body = {}) {
      const action = body?.action ?? body
      return applyButlerAction(store, action)
    },
  }
}
