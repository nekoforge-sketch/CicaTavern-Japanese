// 创作角色卡: making a card by talking it through (server/forge/).
//   Home:     say the idea in a sentence, or pick up a draft.
//   聊想法:   each round the guide says what it understood and asks a few key
//             questions; every option carries a sample line to choose by feel.
//             The sketch beside it fills in as choices are made; any item can
//             be edited or locked.
//   定方案:   the talk written up as a plan; comment on any part and have it revised.
//   状态栏与门面: the plan's status bar and the card's front (cover page, pictures, motion), a page of their own;
//             free to skip, and to come back to at any point after the plan.
//   动笔:     the plan written out step by step (progress shown; a stopped run carries on).
//   打磨:     read and edit the card, have any piece rewritten by a note, draw or
//             upload the avatar, save it as a card and export the PNG.
// The model works in the background; the window polls the draft while it does.
import { t, zh } from '/i18n.js'
import { BRICKS, COC7_INCOMPATIBLE_BRICKS, EFFECTS, EVENT_RATES, VARIABLE_TEMPLATES, bookValue, cleanPath, cleanStatusSpec, layoutFor, planMap, rangeOf, settlePicks, templateVariables } from '/shared/status.js'
import { creationFieldPath, defaultInventoryPath } from '/shared/creation.js'
import { openCreationDialog } from '/creation-dialog.js'
import { COC7 } from '/shared/game/coc7.js'
import { addsText } from '/game-growth.js'
import { splitPath } from '/shared/vars.js'
import { layoutTakes, statusBar } from '/status.js'
import { REFERENCE_FILES, cutShort, cutShortNote, referenceBody, referenceChips } from '/talk.js'
import { TIER_HINTS, novelDigest, novelFile, novelPick, novelTop, readModelContext, readModelPicker, rememberReadModel, tierButtons } from '/novel-read.js'
import { MAX_CROSSBOOKS, MOST_HITS, TYPICAL_HITS, crossbookTotals } from '/shared/crossbook.js'
import { historyStrip } from '/draw-choice.js'

// On a phone the keyboard's Enter key starts a new line (it has no Shift+Enter); the button sends.
const touchKeyboard = matchMedia('(hover: none) and (pointer: coarse)')
const sendsOnEnter = event => event.key === 'Enter' && !event.shiftKey && !event.isComposing && !touchKeyboard.matches
const STEPS = [
  ['discuss', t`聊想法`],
  ['plan', t`定方案`],
  ['look', t`状态栏与门面`],
  ['write', t`动笔`],
  ['plot', t`剧本`],
  ['polish', t`打磨与头像`],
]
// Examples to start from, by kind of card; 换一批 draws four (from all of them while the kind is not said).
const EXAMPLES = {
  single: [
    t`雨夜便利店里遇到的神秘女孩，氛围安静一点`,
    t`修仙宗门里嘴硬心软的师姐`,
    t`末日废土上陪我赶路的旧型机器人`,
    t`每天同一班末班车上，坐在对面看书的人`,
    t`被我从河边捡回家、不肯说出来历的少年`,
    t`古董钟表店里，修了一百年钟的店主`,
    t`我的新室友，好像不太会当人类`,
    t`宫里新来的女官，奉命盯着失宠的我`,
  ],
  ensemble: [
    t`民国旧宅的侦探事务所，我是新来的助手`,
    t`乐队解散前的最后一个夏天，四个人各怀心事`,
    t`山间温泉旅馆，三姐妹和突然上门的继承人`,
    t`王立魔法学院的问题班级，我是新来的班主任`,
    t`一艘深空货船上的五个船员，和一个偷渡客`,
    t`江湖客栈里的掌柜、厨子和跑堂，都有一段过去`,
    t`社团活动室里，三个总也凑不齐人的推理社成员`,
  ],
  world: [
    t`浮空群岛之间跑货的飞艇，我是新雇的领航员`,
    t`一座每晚都会重排街道的城市`,
    t`灵气复苏后的现代都市，我刚觉醒了没用的能力`,
    t`深海殖民站断了联络的第七天`,
    t`妖怪和人类混住的老商店街，我继承了一家杂货铺`,
    t`王朝末年的边关小城，三方势力都在等一封信`,
    t`被大雪封住的山中修道院，有人在夜里敲钟`,
  ],
  game: [
    t`三十天里攒够赎身的钱，从花街逃出去`,
    t`经营一家快倒闭的异世界酒馆，每天结一次账`,
    t`末日避难所的所长，食物、人心和外面的威胁`,
    t`从外门杂役开始修炼，有境界、灵石和宗门声望`,
    t`恋爱模拟：一个学期，四个可以攻略的人`,
    t`地下城探索：每层一个房间，血量、背包和线索`,
    t`宫斗：从答应一路往上，宠爱、位份和人脉`,
  ],
}
const brickLabel = brick => OPTION_GROUPS_LABELS[brick] ?? brick
const examplesFor = kind => (EXAMPLES[kind] ?? Object.values(EXAMPLES).flat())
/** Four examples of a kind at random, not the ones shown just now where there are enough. */
function drawExamples(kind, shown = []) {
  const pool = examplesFor(kind)
  const fresh = pool.filter(text => !shown.includes(text))
  const from = fresh.length >= 4 ? fresh : pool
  return [...from].sort(() => Math.random() - 0.5).slice(0, 4)
}
// The picks about the card before talking (server/forge/prompts.mjs CARD_CHOICES), in groups that combine.
// one: a single value ('' = not said, the guide goes by the talk); many: any of them; flag: on or off.
const RULE_SYSTEM_PICK = { key: 'ruleSystem', kind: 'one', label: t`规则系统`, defaultValue: 'cica', values: [['cica', t`CicaTavern 原生规则`], [COC7, t`CoC7 调查`]] }
const OPTION_GROUPS = [
  { key: 'cast', kind: 'one', label: t`故事核心角色`, values: [['', t`随故事决定`], ['single', t`单核心人物`], ['ensemble', t`多人核心（群像）`]], hint: t`指由 AI 重点塑造的主要登场角色/同伴或攻略对象数量（群像为 2～4 位各有目的的关键人物），与上方你扮演的主角卡（PC）不冲突。` },
  { key: 'world', kind: 'flag', label: t`世界观`, values: [[false, t`不强调`], [true, t`重世界观`]], hint: t`地点、势力、规则写得具体，模型兼任叙述者，适合冒险、探索、模拟。可以和群像、玩法一起选。` },
  { key: 'gender', kind: 'one', label: t`AI 角色性别`, values: [['', t`不限`], ['female', t`女性`], ['male', t`男性`], ['mixed', t`男女都有`]], hint: t`AI 创作的核心角色的性别；给我灵感和交给 Cica 也按它来。` },
  // <user>'s own: how the card calls them. 不限 sends nothing; the summary says whose gender it is.
  { key: 'userGender', kind: 'one', label: t`你的性别`, values: [['', t`不限`], ['female', t`女`], ['male', t`男`]], short: label => t`你是${label}`, hint: t`你在故事里是男是女：角色怎么称呼你、用「他」还是「她」都按它写。这里不选，向导聊到你的身份时会问，你在聊天里说了也算。方案页还能改。` },
  { key: 'play', kind: 'many', label: t`玩法`, values: [['bond', t`好感与关系阶段`], ['growth', t`成长与能力`], ['resources', t`经营与资源`], ['countdown', t`倒计时与事件`], ['explore', t`探索与线索`], ['battle', t`战斗与成长`]], coc7Hidden: ['battle'], hint: t`可多选。每种玩法记录对应的数值：好感和信任（性格随它分阶段）、等级和修为、金钱和物资、剩余天数、解锁的地点和线索。战斗与成长用应用内置的规则，不占变量，开局就有检定、回合制战斗、背包和升级。` },
  { key: 'format', kind: 'one', label: t`格式`, values: [['', t`向导定`], ['text', t`纯文本卡`], ['mvu', t`MVU 变量卡`], ['mvu-ui', t`MVU + 美化状态栏`]], hint: t`纯文本：不记录数值。MVU：记录数值，每条回复下面有状态栏。美化状态栏：在 SillyTavern 里也显示成好看的面板（要装酒馆助手）。` },
  // Each shown as a small bar drawn in it (themeTile). The themes from before are being made anew; a draft that has one keeps it.
  { key: 'statusTheme', kind: 'one', tiles: true, label: t`状态栏样式`, values: [['plain', t`简洁`], ['editorial', t`文艺杂志`], ['meadow', t`晴野`], ['sigil', t`夜曜纹章`], ['daybreak', t`晨笺`], ['aquarelle', t`天光云影`], ['cobalt', t`钴蓝`], ['afterschool', t`放课后`], ['lineart', t`线稿`], ['signal', t`信号`], ['mercury', t`流银`], ['redink', t`赤墨`], ['kaleido', t`万华`], ['auto', t`按卡配色`]], when: options => options.format === 'mvu-ui' },
  // 高级选项: folded away, and nothing changes while none is picked. server/forge/bricks.mjs writes what the bricks put in a card.
  { key: 'bricks', kind: 'many', advanced: true, label: t`玩法积木`, values: [['books', t`背包和册子`], ['selfcheck', t`写前自查`], ['events', t`随机事件`], ['judge', t`裁判表`], ['world', t`世界动态`], ['schedule', t`日程`], ['relations', t`关系网`], ['routes', t`路线与结局`], ['creation', t`建角页`]], coc7Hidden: COC7_INCOMPATIBLE_BRICKS, about: {
    books: t`玩的时候能增能减的记录：物品、认识的人、任务、回忆、线索。向导按卡定一到三本，状态栏里显示成表格。`,
    selfcheck: t`模型写之前先过一遍这张卡最容易写崩的地方，比如人物说话走样、设定前后打架。玩家看不到这段，每轮多写一小段。`,
    events: t`程序每轮抽一次，抽中了就发生：路上碰到的人、日常小事、远处传来的消息。不用记数值，纯文本卡也能用。`,
    judge: t`用等级决定成败，不让模型放水：修为、关系深度、势力实力都能比。模型照表判定，SillyTavern 里也有效。和「战斗与成长」只能留一个。`,
    creation: t`开局先填一张表再开始故事：选出身、分点数、写一小段，也能全部随机。填完模型按你选的写开场，写进变量。不想填可以换到普通开场白。`,
    world: t`你不动，世界也在变：几件事各有进度，程序隔几轮推一件往前走一步，模型用一两句让你听到风声。状态栏里看得到走到哪一步。`,
    schedule: t`一天分成几个时段，要紧的人各时段在哪、做什么是定好的：想找谁，得在对的时候去对的地方。状态栏里看得到现在是第几天、哪个时段。适合日常、校园、经营。`,
    relations: t`记下角色彼此之间的关系，不只是他们和你：谁和谁亲、谁和谁有过节、有什么没解开的事。两人同场时模型照着写，关系变了会记下来。适合群像。`,
    routes: t`几条路线各有结局：你做了什么决定走上哪一条，沿路的节点走完了才到结局。走到哪了模型自己记着，状态栏里不显示，免得剧透。`,
  } },
  { key: 'eventRate', kind: 'one', advanced: true, label: t`事件多常见`, values: [['', t`交给向导`], ['rare', t`偶尔`], ['normal', t`常见`], ['often', t`频繁`]], hint: t`偶尔：约八轮一次。常见：约五轮一次。频繁：约三轮一次。`, when: options => options.bricks.includes('events') },
  { key: 'judgeDice', kind: 'one', advanced: true, label: t`运气`, values: [['', t`交给向导`], ['on', t`平手看骰子`], ['off', t`不看运气`]], hint: t`等级一样时怎么定：程序掷骰子，或者由模型按故事判。`, when: options => options.bricks.includes('judge') },
  { key: 'worldRate', kind: 'one', advanced: true, label: t`世界动得多快`, values: [['', t`交给向导`], ['rare', t`慢`], ['normal', t`中`], ['often', t`快`]], hint: t`慢：约八轮动一步。中：约五轮。快：约三轮。`, when: options => options.bricks.includes('world') },
  { key: 'scale', kind: 'one', advanced: true, label: t`卡的规模`, values: [['', t`轻量`], ['standard', t`标准`], ['epic', t`大作`]], hint: t`轻量和以前一样。标准：最多 30 个角色、20 个地点、120 个变量。大作：最多 60 个角色、40 个地点、200 个变量。方案页就是世界目录，配角和地点先写一句话，看过再分批写，写卡的时间和花费都会多很多。` },
  { key: 'plot', kind: 'flag', advanced: true, label: t`剧本`, values: [[false, t`不要`], [true, t`写一份`]], hint: t`选「写一份」：卡写完后先到「剧本」这一步，和向导定好设置、先看大纲再写完整；在那一步什么都没写就保存的话，保存后向导在后台写一份放进卡里。选「不要」也能随时点上面的「剧本」去写。` },
  { key: 'statusPages', kind: 'flag', advanced: true, label: t`状态栏分页`, values: [[false, t`一页`], [true, t`分几页`]], hint: t`变量多时分成几页，比如概览、册子、人物，向导按卡分。`, when: options => options.format === 'mvu-ui' },
]
// Words that ask for another card's own text. Asked for with a card only being learned from, the page asks first.
const COPY_WORDS = /照搬|照抄|抄过来|搬过来|原文|原样|原封不动|一模一样|复制(这张|那张|它|原)|照着(它|这张|那张|原卡)写|直接用(它|这张|那张|原卡|原来)/
const OPTION_GROUPS_LABELS = Object.fromEntries(OPTION_GROUPS.find(group => group.key === 'bricks').values)
const NO_OPTIONS = { cast: '', world: false, gender: '', userGender: '', play: [], format: '', statusTheme: 'plain', bricks: [], eventRate: '', judgeDice: '', worldRate: '', scale: '', statusPages: false, plot: false }
/** The examples that fit the picks (EXAMPLES is by the old kinds). */
const exampleKind = options => (options.play?.length || options.format.startsWith('mvu') ? 'game' : options.world ? 'world' : options.cast || '')
/** The picks in a few words, for the sketch's folded row. */
function optionsSummary(options) {
  const words = OPTION_GROUPS.flatMap(group => {
    if (group.when && !group.when(options)) return []
    const value = options[group.key]
    if (group.kind === 'many') return value.map(v => group.values.find(([key]) => key === v)?.[1]).filter(Boolean)
    if (group.kind === 'flag') return value ? [group.values[1][1]] : []
    const label = value && !(group.key === 'statusTheme' && value === 'plain') ? group.values.find(([key]) => key === value)?.[1] : ''
    return label ? [group.short ? group.short(label) : label] : []
  })
  if (options.ruleSystem === COC7) words.unshift(t`CoC7 调查`)
  return words.length ? words.join(t`、`) : t`都交给向导`
}
// 出三版来挑: the angle each version takes (server/forge/prompts.mjs PLAN_ANGLES).
const PLAN_ANGLE = { close: t`贴着聊的来`, bold: t`更大胆`, shift: t`换个切入` }
// The cliché checks' names (server/forge/write.mjs LINT), which the draft keeps in Chinese.
const LINT_TEXT = new Map([
  [zh`破折号`, t`破折号`], [zh`模糊词`, t`模糊词`], [zh`表情套话`, t`表情套话`], [zh`声线套话`, t`声线套话`],
  [zh`陈旧比喻`, t`陈旧比喻`], [zh`夸张情绪`, t`夸张情绪`], [zh`否定转折`, t`否定转折`], [zh`名称不具体`, t`名称不具体`],
  [zh`写给作者的话`, t`写给作者的话`], [zh`隔着讲情绪`, t`隔着讲情绪`], [zh`假主语`, t`假主语`], [zh`解释原因`, t`解释原因`],
])
/** An entry's name, or "开场白2" (how the server names an opening) as the page says it. */
const pieceName = target => {
  const n = /^开场白(\d+)$/.exec(target)?.[1]
  return n ? t`开场 ${n}` : target
}
// A plan's world kind, which the server keeps as 真实 or 架空 whatever the card's language.
const WORLD_KIND = new Map([[zh`真实`, t`真实`], [zh`架空`, t`架空`]])
const STRATEGY = { constant: [t`常驻`, 'on'], keyword: [t`提到时`, 'key'], off: [t`不发送`, 'off'] }
const POSITION = { before: t`角色定义前`, after: t`角色定义后`, depth: t`紧挨着回复（深度 0）` }
const STAGE_TEXT = { discuss: t`聊想法`, plan: t`定方案`, look: t`状态栏与门面`, write: t`动笔`, plot: t`剧本`, polish: t`打磨与头像` }
// How a tracked variable shows in the status bar, and the value type each implies (hidden keeps its own).
const SHOWS = [['meter', t`进度条`], ['number', t`数字`], ['rating', t`星级`], ['text', t`文字`], ['badge', t`徽章`], ['long', t`长文字`], ['tags', t`标签`], ['list', t`列表`], ['table', t`表格`], ['flag', t`是或否`], ['map', t`地图`], ['forms', t`形态链`], ['types', t`克制图`], ['hidden', t`不显示`]]
// 变量模板 (web/shared/status.js VARIABLE_TEMPLATES): a set of variables for a kind of story.
const TEMPLATE_TEXT = { romance: t`恋爱日常`, adventure: t`冒险闯荡`, mystery: t`悬疑调查`, survival: t`荒野求生`, growth: t`修炼成长`, business: t`经营养成` }
const SHOW_TYPE = { meter: 'number', number: 'number', rating: 'number', text: 'string', badge: 'string', long: 'string', tags: 'list', list: 'list', table: 'book', flag: 'boolean', map: 'book', forms: 'book', types: 'string' }

/** The variables' initial values as the card's [InitVar] will have them (server/forge/write.mjs typedValue). */
function initialOf(variables) {
  const root = {}
  for (const v of variables) {
    const keys = splitPath(cleanPath(v.path))
    if (!keys.length) continue
    const raw = String(v.initial ?? '').trim()
    let value = raw
    if (v.type === 'number') value = Number.isFinite(Number(raw)) && raw !== '' ? Number(raw) : 0
    else if (v.type === 'boolean') value = /^(true|是|有|1)$/i.test(raw) // i18n-ignore: values typed into the card
    else if (v.type === 'list') value = raw ? raw.split(/[、,，]/).map(s => s.trim()).filter(Boolean) : []
    else if (v.type === 'book') value = bookValue(raw, v.columns)
    let at = root
    for (const key of keys.slice(0, -1)) at = at[key] = at[key] && typeof at[key] === 'object' ? at[key] : {}
    at[keys.at(-1)] = value
  }
  return root
}
const MANAGE_PROVIDERS = '__manage_providers__'
// In the same list: the window of the player's 附加提示词 for the guide (web/tool-prompts.js).
const TOOL_PROMPTS = '__tool_prompts__'
const ICON_LOCK = '<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="4.5" y="9" width="11" height="7.5" rx="2"/><path d="M7 9V6.5a3 3 0 0 1 6 0V9"/></svg>'
const ICON_OPEN = '<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="4.5" y="9" width="11" height="7.5" rx="2"/><path d="M7 9V6.5a3 3 0 0 1 5.6-1.5"/></svg>'
const ICON_CLOSE = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15"/></svg>'
const ICON_ZOOM = '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5"/><path d="m12.2 12.2 4.3 4.3M8.5 6.3v4.4M6.3 8.5h4.4"/></svg>'
const ICON_NEW = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4v12M4 10h12"/></svg>'

function ago(iso) {
  const min = Math.floor((Date.now() - new Date(iso).getTime()) / 60000)
  if (min < 1) return t`刚刚`
  if (min < 60) return t`${min} 分钟前`
  const hours = Math.floor(min / 60)
  if (hours < 24) return t`${hours} 小时前`
  const days = Math.floor(hours / 24)
  return days === 1 ? t`昨天` : t`${days} 天前`
}

/** Any picture the page can load, as PNG (cards carry their data in PNG text chunks); also used by 修改角色卡. */
export async function pngOf(url) {
  const img = new Image()
  // onload rather than decode(): decode() can wait forever while the page is in the background.
  await new Promise((resolve, reject) => {
    img.onload = resolve
    img.onerror = () => reject(new Error(t`读不了头像图片，换一张试试`))
    img.src = url
  })
  const scale = Math.min(1, 1024 / Math.max(img.naturalWidth, img.naturalHeight))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(img.naturalWidth * scale)
  canvas.height = Math.round(img.naturalHeight * scale)
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/png')
}

// The start page's sources (sourceTile): a clip, an open book, a stack of pages, two books with a way between them.
const SOURCE_ICONS = {
  file: '<svg viewBox="0 0 24 24"><path d="M15.5 6.5 8 14a2.1 2.1 0 0 0 3 3l7.8-7.8a4 4 0 0 0-5.7-5.7L5.4 11.2a6 6 0 0 0 8.5 8.5l6.6-6.6"/></svg>',
  novel: '<svg viewBox="0 0 24 24"><path d="M3 5.5c2.7-1 5.7-.8 9 1v13c-3.3-1.8-6.3-2-9-1zM21 5.5c-2.7-1-5.7-.8-9 1v13c3.3-1.8 6.3-2 9-1z"/></svg>',
  book: '<svg viewBox="0 0 24 24"><path d="M5 4.5h11a3 3 0 0 1 3 3v12H8a3 3 0 0 1-3-3zM5 16.5a3 3 0 0 1 3-3h11M9 8.5h6"/></svg>',
  cross: '<svg viewBox="0 0 24 24"><path d="M3 6.5h6v12H3zM15 6.5h6v12h-6zM9.5 12.5h5M12.5 10l2.5 2.5-2.5 2.5"/></svg>',
}

/**
 * @param deps - { api, el, toast, guard, openProviders, onCardSaved, startChatWith, makeVisualNovel(cardId, places),
 *   pickDraw(options) (web/draw-choice.js: the 画图方式 and model for the avatar), openTrial(cardId, { changed }) (试玩体检) }
 */
export function initForge({ api, el, toast, guard, saveDownload = null, exportPack = null, openProviders, openOriginal = null, createOpeningPage = null, openToolPrompts = null, onCardSaved, startChatWith, makeVisualNovel, prepareArt = null, pickDraw, createVoicePicker = null, createAiVoiceControl = null, previewCastVoice = null, castVoiceName = null, openTrial, openRules, onClosed, onActorsChanged = null, onCreateActor = null, getBooks = () => [], onBooksChanged = null }) {
  const $ = id => document.getElementById(id)
  const dialog = $('forge-dialog')
  const state = {
    draft: null, // the open draft as the server shows it; null on the home view
    list: [],
    models: [],
    defaultModel: '',
    // Picks for the latest round: question id → { labels: Set, delegate, custom, other }.
    picks: new Map(),
    picksFor: '', // `${draftId}:${round}` the picks belong to
    notes: new Map(), // plan section → comment
    planText: '',
    idea: '',
    originalOpening: null,
    originalPage: null,
    originalSearch: null,
    references: [], // the home view's files, as the server read them, for the new draft
    homeReading: '', // which of them is open
    readingRef: '', // the draft's reference open above the box
    options: { ...NO_OPTIONS }, // the home view's picks for a new draft (OPTION_GROUPS)
    brickEdit: null, // direct inline brick editor state ({ draftId, brick, data })
    creationPreview: null, // ephemeral trial-fill preview on the plan page (no chat created)
    actors: [], // standalone actors (PC / NPC) available to cast in a new story
    actorIds: [],
    playerActorId: '',
    actorsOpen: true,
    castSearch: '',
    castCollapsed: new Set(),
    worldbookIds: [],
    referenceBookIds: [],
    ideas: [], // 给我灵感: the batch shown
    ideasSeen: [], // titles shown so far, for 换一批 to bring new ones
    ideasBusy: false,
    examples: null, // the examples shown before any ideas (drawExamples)
    cicaBusy: false, // 交给 Cica: one idea being thought of
    previewValues: {}, // 数值预览: draft id → path → value where the sliders are
    homeModel: '',
    retryPick: { key: '', model: '' }, // 换个模型重写: the model picked under an error (key: the draft and the error)
    poll: null,
    shown: '', // what the main area last showed, to re-render only on change
    open: new Set(), // entries shown in full on the polish view
    editing: null, // the piece being edited by hand: entry name, "开场白N", "description" or "notes"
    // What that editor holds ({ draftId, target, text }), kept until saved or dropped: the column is drawn again
    // when an entry opens, a picture comes or a rewrite starts, and the typing went with it.
    editText: null,
    noteFor: null, // the piece a rewrite note is being written for
    noteText: '',
    avatarDesc: null, // the avatar scene as the user edits it; null = the plan's
    settingsName: '', // 设置 → 你的名字; '' when not filled in (the default 你)
  }
  const view = {}

  // ─── Skeleton ─────────────────────────────────────────────────────────
  function layout() {
    view.title = el('span', { class: 'forge-sub' })
    view.steps = el('ol', { class: 'forge-steps' })
    view.model = el('select', { class: 'forge-model', title: t`和你聊、写方案用哪个模型`, onchange: () => changeModel() })
    // Back to the start: a new card, or another draft. Words, not just an icon: as an icon it went unnoticed.
    view.home = el('button', { type: 'button', class: 'btn ghost small forge-new', title: t`回到开始页：写一张新卡，或打开别的草稿`, onclick: () => goHome() }, [el('span', { html: ICON_NEW }), el('span', { text: t`新卡 · 草稿` })])
    const close = el('button', { type: 'button', class: 'btn ghost icon', title: t`关闭（草稿会保留）`, 'aria-label': t`关闭`, html: ICON_CLOSE, onclick: () => dialog.close() })
    view.main = el('div', { class: 'forge-main' })
    view.sketch = el('aside', { class: 'forge-sketch' })
    view.composer = el('textarea', {
      class: 'forge-input',
      rows: 2,
      placeholder: t`也可以直接说想法，比如：想要她说话带点毒舌`,
      oninput: () => updateFoot(),
      onkeydown: event => {
        if (sendsOnEnter(event)) {
          event.preventDefault()
          send()
        }
      },
    })
    view.planText = el('textarea', { class: 'forge-input', rows: 2, placeholder: t`对方案的总体意见，比如：配角太多了，只留店长`, oninput: () => { state.planText = view.planText.value; updateFoot() } })
    view.file = el('input', { type: 'file', accept: REFERENCE_FILES, multiple: true, hidden: true, onchange: () => addFiles() })
    view.attach = attachButton()
    view.attachPlan = attachButton()
    view.refList = el('div', { class: 'ce-refs' })
    view.refText = el('div', { class: 'ce-ref-text', hidden: true })
    view.refStudy = el('div', { class: 'forge-study-list' })
    view.refs = el('div', { class: 'forge-refbar', hidden: true }, [view.refList, view.refStudy, view.refText])
    view.pickCount = el('span', { class: 'forge-count' })
    view.undo = el('button', { type: 'button', class: 'btn ghost small', text: t`撤回上一轮`, title: t`去掉你上一次的回答和向导对它的回复`, onclick: () => undo() })
    view.toPlan = el('button', { type: 'button', class: 'btn', text: t`差不多了，出方案`, onclick: () => makePlan() })
    view.toPlans = el('button', { type: 'button', class: 'btn ghost', text: t`出三版来挑`, title: t`同一段讨论先写三版提纲：贴着聊的、更大胆的、换个切入的，挑一版再写成完整方案。比直接出方案多一次很短的请求。`, onclick: () => makePlan(true) })
    view.send = el('button', { type: 'button', class: 'btn primary', text: t`继续聊`, onclick: () => send() })
    view.back = el('button', { type: 'button', class: 'btn ghost', text: t`回去接着聊`, onclick: () => setStage('discuss') })
    view.revise = el('button', { type: 'button', class: 'btn', text: t`让 AI 修改`, onclick: () => revise() })
    view.write = el('button', { type: 'button', class: 'btn primary', text: t`开始写这张卡`, onclick: () => startWrite() })
    view.investigator = el('button', { type: 'button', class: 'btn small', hidden: true, onclick: () => prepareInvestigator(state.draft) })
    view.rewriteAll = el('button', { type: 'button', class: 'btn ghost', text: t`按这个方案重写`, title: t`从头再写一遍：已写的内容和你的修改会被替换`, onclick: () => startWrite(true) })
    view.toLook = el('button', { type: 'button', class: 'btn', text: t`下一步：状态栏与门面`, title: t`调状态栏和开场页。可以跳过，写完卡再回来调`, onclick: () => setStage('look') })
    view.lookBack = el('button', { type: 'button', class: 'btn ghost', text: t`回到方案`, onclick: () => setStage('plan') })
    view.toPlanBack = el('button', { type: 'button', class: 'btn ghost', text: t`回到方案`, onclick: () => setStage('plan') })
    view.saved = el('span', { class: 'forge-count' })
    view.chat = el('button', { type: 'button', class: 'btn', text: t`开始对话`, onclick: () => startChat() })
    view.rules = el('button', { type: 'button', class: 'btn', text: t`游戏规则`, onclick: () => openRules?.(state.draft?.card?.savedCardId) })
    // Opens the window only: nothing is sent until 开始试玩 there (every run costs).
    view.trial = el('button', { type: 'button', class: 'btn', text: t`试玩体检`, onclick: () => startTrial() })
    view.vn = el('button', { type: 'button', class: 'btn', text: t`做成视觉小说`, title: t`保存这张卡，开一个新对话进入视觉小说模式：选画图方式，备齐角色名册、立绘和表情，再给方案里的地点画背景`, onclick: () => startVn() })
    view.png = el('a', { class: 'btn', text: t`导出 PNG`, title: t`图片里带着整张卡，SillyTavern 可以直接导入`, onclick: event => {
      // The phone app saves it itself (saveDownload).
      if (!saveDownload) return
      event.preventDefault()
      const link = new URL(view.png.href)
      saveDownload(link.pathname + link.search, view.png.download, 'image/png')
    } })
    view.save = el('button', { type: 'button', class: 'btn primary', text: t`保存故事`, onclick: () => saveCard() })
    view.polishFoot = el('div', { class: 'forge-foot' }, [el('div', { class: 'forge-actions' }, [view.toPlanBack, el('span', { class: 'grow' }), view.saved, view.png, view.trial, view.rules, view.vn, view.chat, view.save])])
    // 剧本: on to 打磨与头像 (with a plot or without one).
    view.toPolish = el('button', { type: 'button', class: 'btn primary', text: t`下一步：打磨与头像`, onclick: () => setStage('polish') })
    view.plotFoot = el('div', { class: 'forge-foot' }, [el('div', { class: 'forge-actions' }, [el('span', { class: 'hint', text: t`剧本可以不写：不写，这张卡照样能玩，以后也能在「修改角色卡 → 剧本」里补。` }), el('span', { class: 'grow' }), view.toPolish])])
    view.discussFoot = el('div', { class: 'forge-foot' }, [view.composer, el('div', { class: 'forge-actions' }, [view.attach, view.investigator, view.pickCount, el('span', { class: 'grow' }), view.undo, view.toPlans, view.toPlan, view.send])])
    view.planFoot = el('div', { class: 'forge-foot' }, [view.planText, el('div', { class: 'forge-actions' }, [view.back, view.lookBack, view.attachPlan, el('span', { class: 'grow' }), view.rewriteAll, view.revise, view.toLook, view.write])])
    view.body = el('div', { class: 'forge-body' }, [view.main, view.sketch])
    dialog.replaceChildren(
      el('div', { class: 'forge' }, [
        el('header', { class: 'forge-head' }, [
          el('div', { class: 'forge-titles' }, [el('h2', { text: t`创建故事` }), view.title]),
          view.steps,
          el('div', { class: 'forge-tools' }, [view.model, view.home, close]),
        ]),
        view.body,
        view.refs,
        view.discussFoot,
        view.planFoot,
        view.plotFoot,
        view.polishFoot,
        view.file,
      ]),
    )
  }

  /** One of the places a card can start from, on the start page: its picture, its name and a line on what it does. */
  function sourceTile(icon, name, about, onclick, id) {
    return el('button', { type: 'button', id, class: 'forge-source', onclick }, [
      el('span', { class: 'forge-source-icon', 'aria-hidden': 'true', html: SOURCE_ICONS[icon] }),
      el('span', { class: 'forge-source-text' }, [el('b', { text: name }), el('span', { text: about })]),
    ])
  }

  function attachButton() {
    return el('button', { type: 'button', class: 'btn ghost small', text: t`附文件`, title: t`附资料给向导读：设定、小说原文（txt、md），一张卡（PNG、JSON），或世界书。之后聊天、写方案和写卡都照着它`, onclick: () => view.file.click() })
  }

  // ─── Data ─────────────────────────────────────────────────────────────
  async function loadModels() {
    const data = await api('/api/models').catch(() => ({ choices: [], defaultModel: '' }))
    state.models = data.choices.filter(m => m.id.includes('/'))
    state.defaultModel = data.defaultModel || ''
  }

  function apply(draft) {
    const before = state.draft
    state.draft = draft
    // A job started or going on: watched, so the chip shows once the dialog is closed (however it closes).
    if (draft.job && !background.timer) watchBackground()
    // A new round, or the same round answered again (换一组问题): new questions, fresh picks.
    const round = `${draft.id}:${draft.rounds.length}:${draft.rounds.at(-1)?.assistant?.at ?? ''}`
    if (state.picksFor !== round) {
      state.picks = new Map()
      state.picksFor = round
    }
    if (before?.id !== draft.id) {
      state.notes = new Map()
      state.brickEdit = null
      state.creationPreview = null
      state.avatarDesc = null
      state.planText = ''
      view.composer.value = ''
      view.planText.value = ''
    }
    render()
    schedule()
  }

  function schedule() {
    clearTimeout(state.poll)
    if (!state.draft?.job || !dialog.open) return
    const id = state.draft.id
    state.poll = setTimeout(async () => {
      try {
        const before = state.draft
        if (before?.id !== id) return
        const latest = await api(`/api/forge/${id}`)
        if (state.draft === before) apply(latest)
      } catch {
        schedule()
      }
    }, 900)
  }

  // ─── Rendering ────────────────────────────────────────────────────────
  function render() {
    const draft = state.draft
    view.title.textContent = draft ? [draft.title, draft.originalOpening?.name, draft.originalOpening?.label].filter(Boolean).join(' · ') : ''
    renderSteps()
    renderModels()
    view.home.hidden = !draft
    view.body.classList.toggle('home', !draft)
    // Writing and polishing are about the card itself, and the look about its bar and front: the talk's sketch steps aside.
    view.body.classList.toggle('wide', Boolean(draft && (draft.stage === 'look' || draft.stage === 'write' || draft.stage === 'plot' || draft.stage === 'polish')))
    view.discussFoot.hidden = !draft || draft.stage !== 'discuss'
    // 状态栏与门面 shares the plan's foot: 提意见 there is sent with 按意见修改方案 the same way.
    view.planFoot.hidden = !draft || (draft.stage !== 'plan' && draft.stage !== 'look')
    view.polishFoot.hidden = !draft || draft.stage !== 'polish'
    view.plotFoot.hidden = !draft || draft.stage !== 'plot'
    renderMain()
    renderSketch()
    renderReferences()
    updateFoot()
  }

  /** The draft's material, above the box while there is talk to go by it. */
  function renderReferences() {
    const draft = state.draft
    const list = draft && (draft.stage === 'discuss' || draft.stage === 'plan') ? draft.references ?? [] : []
    view.refs.hidden = !list.length
    const key = JSON.stringify([draft?.id, list.map(item => [item.id, item.mode]), Boolean(draft?.job)])
    if (key === state.refsShown) return
    state.refsShown = key
    if (!list.some(item => item.id === state.readingRef)) closeReading()
    view.refList.replaceChildren(...(list.length ? referenceChips(el, list, { open: toggleReading, drop: dropReference, locked: Boolean(draft.job), studied: true }) : []))
    view.refStudy.replaceChildren(...list.filter(item => item.structure).map(item => studyRow(item, { locked: Boolean(draft.job), change: changeDraftMode })))
  }

  /** A card among the material: what is being learned from it, and the way to its content. */
  function studyRow(item, { locked = false, change, take = null }) {
    const { title, bricks } = item.structure
    const copying = item.mode === 'content'
    const found = bricks.map(brickLabel)
    return el('div', { class: 'forge-study' }, [
      el('span', { class: 'hint', text: copying ? t`「${title}」：使用原文。做出来的卡会写明参考了它和它的作者。` : found.length ? t`「${title}」：只学结构，不读内容。认出了${found.join(t`、`)}。` : t`「${title}」：只学结构，不读内容。` }),
      take && !copying ? el('button', { type: 'button', class: 'btn ghost small', text: t`照这个结构选上`, onclick: () => take(item) }) : null,
      el('button', { type: 'button', class: 'btn ghost small', disabled: locked, text: copying ? t`改回只学结构` : t`使用原文…`, onclick: guard(async () => change(item, !copying)) }),
    ].filter(Boolean))
  }

  /** Whether the player says the author allows it: nothing of the card's reaches the model before they do. */
  function askToCopy({ title, author, notes }) {
    return new Promise(resolve => {
      const box = el('input', { type: 'checkbox' })
      const go = el('button', { type: 'button', class: 'btn primary', disabled: true, text: t`使用原文` })
      box.addEventListener('change', () => { go.disabled = !box.checked })
      const done = answer => {
        dialog.close()
        dialog.remove()
        resolve(answer)
      }
      go.addEventListener('click', () => done(true))
      const dialog = el('dialog', { class: 'dialog forge-copy' }, [
        el('h2', { text: t`要用「${title}」里的原文和素材吗？` }),
        el('p', { text: t`这张卡的内容属于它的作者。很多卡写明了不许二传和二创，请先看作者的说明，确认对方允许这样使用，尊重作者的版权。` }),
        el('p', { class: 'hint', text: author ? t`原作者：${author}` : t`这张卡没有写作者，确认起来要更小心。` }),
        notes ? el('blockquote', { text: notes }) : null,
        el('p', { text: t`确认之后，向导会读这张卡的全文。做出来的卡，作者写你的名字，不写 CicaTavern，简介末尾写上参考的卡名、原作者和声明。` }),
        el('p', { class: 'hint', text: t`免责声明：CicaTavern 不检查授权，也不替你承担责任。用不用、怎么用由你决定，由此产生的责任由你承担。` }),
        el('label', { class: 'check-row' }, [box, el('span', { text: t`我已确认原作者允许这样使用` })]),
        el('div', { class: 'row forge-copy-actions' }, [el('button', { type: 'button', class: 'btn ghost', text: t`只学结构`, onclick: () => done(false) }), go]),
      ].filter(Boolean))
      dialog.addEventListener('cancel', event => {
        event.preventDefault()
        done(false)
      })
      document.body.append(dialog)
      dialog.showModal()
    })
  }

  const changeDraftMode = async (item, copying) => {
    if (copying && !(await askToCopy(item.structure))) return
    apply(await api(`/api/forge/${state.draft.id}/references/${item.id}`, { method: 'PUT', body: { mode: copying ? 'content' : 'structure', confirmed: copying } }))
  }

  const changeHomeMode = async (item, copying) => {
    if (copying && !(await askToCopy(item.structure))) return
    item.mode = copying ? 'content' : 'structure'
    item.confirmed = copying
    redrawHome()
  }

  /** 照这个结构选上: what was found in the card, as picks of the player's own to change. */
  function takeStructure({ structure }) {
    const next = { ...state.options, bricks: [...new Set([...state.options.bricks, ...structure.bricks])], ...(structure.scale ? { scale: structure.scale } : {}), ...(structure.format !== 'text' ? { format: structure.format } : {}) }
    state.options = settlePicks(next, state.options)
    state.advancedOpen = true
    redrawHome()
    toast(t`已选上，可以在高级选项里再改。`)
  }

  /** Before words that ask for a card's text go out: the same question as the button's. */
  async function offerCopy(text, cards, change) {
    if (!COPY_WORDS.test(text)) return
    for (const item of cards.filter(card => card.structure && card.mode !== 'content')) await change(item, true)
  }

  function closeReading() {
    state.readingRef = ''
    view.refText.hidden = true
    view.refText.replaceChildren()
  }

  function renderSteps() {
    const draft = state.draft
    const at = draft ? STEPS.findIndex(([id]) => id === draft.stage) : -1
    const key = JSON.stringify([draft?.id, at, Boolean(draft?.job), Boolean(draft?.plan), Boolean(draft?.card), Boolean(draft?.card?.writtenAt)])
    if (key === state.stepsShown) return
    state.stepsShown = key
    view.steps.replaceChildren(
      ...STEPS.map(([id, label], i) => {
        const has = { discuss: true, plan: Boolean(draft?.plan), look: Boolean(draft?.plan), write: Boolean(draft?.card), plot: Boolean(draft?.card?.writtenAt), polish: Boolean(draft?.card?.writtenAt) }
        const reachable = draft && !draft.job && has[id]
        const done = i < at || (has[id] && id !== 'write' && i !== at) || (id === 'write' && draft?.card?.writtenAt)
        return el('li', { class: i === at ? 'now' : done ? 'done' : '' }, [
          el('button', { type: 'button', disabled: !reachable || i === at, onclick: () => setStage(id) }, [el('span', { class: 'n', text: String(i + 1) }), el('span', { text: label })]),
        ])
      }),
    )
  }

  /** `force`: rebuild even when nothing changed (to put the choice back after 管理模型供应商…). */
  function renderModels(force = false) {
    const draft = state.draft
    const current = draft ? draft.model : state.homeModel
    const known = state.models.some(m => m.id === state.defaultModel)
    const label = m => `${m.group} · ${m.label}`
    view.model.disabled = Boolean(draft?.job)
    // Rebuilding the list on every poll would also close it under the user's mouse.
    const key = JSON.stringify([current, state.defaultModel, state.models.map(label)])
    if (!force && key === state.modelsShown) return
    state.modelsShown = key
    view.model.replaceChildren(
      ...[
        el('option', { value: '', selected: !current, text: known ? t`默认模型（${label(state.models.find(m => m.id === state.defaultModel))}）` : t`默认模型（还没选）` }),
        ...state.models.map(m => el('option', { value: m.id, selected: m.id === current, text: label(m) })),
        current && !state.models.some(m => m.id === current) ? el('option', { value: current, selected: true, text: t`${current}（不可用）` }) : null,
        el('option', { value: MANAGE_PROVIDERS, text: t`管理模型供应商…` }),
        openToolPrompts ? el('option', { value: TOOL_PROMPTS, text: t`附加提示词…` }) : null,
      ].filter(Boolean),
    )
  }

  /** In the talk, keep the reader at the bottom when they were there; elsewhere, where they were. */
  function keepScroll(fn, stick) {
    const box = view.main
    const atBottom = stick && box.scrollHeight - box.scrollTop - box.clientHeight < 80
    const top = box.scrollTop
    fn()
    box.scrollTop = atBottom ? box.scrollHeight : top
  }

  /** What the main column shows, as a key: it is redrawn only when this changes. */
  function mainKey(draft) {
    // The job counts by which one it is, not by its progress: fillBusy keeps that current.
    const job = draft?.job ? [draft.job.kind, draft.job.step, draft.job.startedAt, draft.job.retry?.attempt ?? 0] : null
    return draft ? JSON.stringify([draft.id, draft.stage, draft.rounds.length, draft.rounds.at(-1)?.assistant?.at, job, draft.error, draft.plan ? draft.updatedAt : '', draft.missingBricks ?? [], draft.planOptions.map(option => option.written).join(), state.listEdit, state.editing, state.noteFor, [...state.open].join()]) : `home:${state.list.length}:${state.list.map(d => d.updatedAt).join()}`
  }

  function renderMain() {
    const draft = state.draft
    const key = mainKey(draft)
    if (key === state.shown) {
      if (draft?.job && state.busy?.working.isConnected) keepScroll(() => fillBusy(draft.job), draft.stage === 'discuss')
      if (draft?.job && state.writeClock?.isConnected) state.writeClock.textContent = state.writeClock.dataset.prefix + elapsed(draft.job.startedAt)
      return
    }
    // A different draft or stage starts at its top (the talk at its newest round).
    const place = draft ? `${draft.id}:${draft.stage}` : 'home'
    const first = state.place !== place
    state.place = place
    state.shown = key
    keepScroll(() => {
      if (!draft) view.main.replaceChildren(homeView())
      else if (draft.stage === 'polish' && draft.card) view.main.replaceChildren(polishView(draft))
      else if (draft.stage === 'plot' && draft.card) view.main.replaceChildren(plotStepView(draft))
      else if (draft.stage === 'write' && draft.card) view.main.replaceChildren(writeView(draft))
      else if (draft.stage === 'plan' && draft.plan && !(draft.job?.kind === 'discuss')) view.main.replaceChildren(planView(draft))
      else if (draft.stage === 'look' && draft.plan && !(draft.job?.kind === 'discuss')) view.main.replaceChildren(lookView(draft))
      else view.main.replaceChildren(threadView(draft))
    }, draft?.stage === 'discuss')
    if (first) view.main.scrollTop = draft && draft.stage !== 'discuss' ? 0 : view.main.scrollHeight
  }

  function castSummary(playerActorId, actorIds) {
    const names = []
    const pc = playerActorId ? state.actors.find(a => a.id === playerActorId) : null
    if (pc) names.push(t`主角：${pc.name}`)
    const npcs = (actorIds ?? []).map(id => state.actors.find(a => a.id === id)).filter(Boolean)
    if (npcs.length) names.push(t`同伴：${npcs.map(a => a.name).join(t`、`)}`)
    return names.length ? names.join(' · ') : t`未选人物卡（由 AI 创作）`
  }

  function worldbooksSummary({ worldbookIds, referenceBookIds }) {
    const books = getBooks?.() ?? []
    const names = ids => (ids ?? []).map(id => books.find(book => book.id === id)?.name).filter(Boolean).join(t`、`)
    const mounted = names(worldbookIds)
    const reference = names(referenceBookIds)
    return [mounted ? t`随故事挂载：${mounted}` : '', reference ? t`仅供创作参考：${reference}` : ''].filter(Boolean).join(' · ')
  }

  function worldbooksPanel({ worldbookIds, referenceBookIds }, onApply, { disabled = false, onCancel = null, onStartBook = null } = {}) {
    const mountedIds = new Set(worldbookIds ?? [])
    const referenceIds = new Set(referenceBookIds ?? [])
    const books = (getBooks?.() ?? []).filter(book => book.entries > 0 || mountedIds.has(book.id) || referenceIds.has(book.id))
    const rows = books.map(book => {
      const checked = mountedIds.has(book.id) || referenceIds.has(book.id)
      const input = el('input', { type: 'checkbox', checked, disabled })
      const mode = el('select', { 'aria-label': t`${book.name}的使用方式`, disabled: disabled || !checked, hidden: !checked }, [
        el('option', { value: 'mount', text: t`随故事挂载` }),
        el('option', { value: 'reference', text: t`仅供创作参考` }),
      ])
      mode.value = referenceIds.has(book.id) && !mountedIds.has(book.id) ? 'reference' : 'mount'
      input.addEventListener('change', () => {
        if (input.checked && rows.filter(row => row.input.checked).length > 12) {
          input.checked = false
          toast(t`最多选 12 本世界书`)
          return
        }
        mode.hidden = mode.disabled = !input.checked
        if (startBook) startBook.hidden = rows.filter(row => row.input.checked).length !== 1
      })
      return { id: book.id, input, mode, node: el('div', { class: 'forge-attach-row' }, [
        el('label', { class: 'check-row', title: book.description || book.name }, [input, el('span', { text: book.name })]),
        mode,
      ]) }
    })
    const applyPick = guard(async () => {
      confirmPick.disabled = true
      for (const row of rows) { row.input.disabled = true; row.mode.disabled = true }
      try {
        await onApply({
          worldbookIds: rows.filter(row => row.input.checked && row.mode.value === 'mount').map(row => row.id),
          referenceBookIds: rows.filter(row => row.input.checked && row.mode.value === 'reference').map(row => row.id),
        })
      } finally {
        confirmPick.disabled = disabled
        for (const row of rows) { row.input.disabled = disabled; row.mode.disabled = disabled || !row.input.checked }
      }
    })
    const confirmPick = el('button', { type: 'button', class: 'btn small primary', disabled, text: t`确定`, onclick: () => applyPick() })
    const startBook = onStartBook ? el('button', {
      type: 'button', class: 'btn small', hidden: rows.filter(row => row.input.checked).length !== 1,
      text: t`照这本书制卡`, title: t`将选中的一本世界书作为原本，按所选详略把条目写进新卡`,
      onclick: () => { const chosen = rows.find(row => row.input.checked); if (chosen) onStartBook(chosen.id) },
    }) : null
    return el('div', { class: 'forge-cast' }, [
      books.length ? el('p', { class: 'hint', text: t`所选世界书都会供向导参考。随故事挂载的书也会在新对话中生效。` })
        : el('p', { class: 'hint', text: t`应用里还没有世界书。可以先在「世界书 → 从小说抽取」里做一本，或者导入一本。` }),
      ...rows.map(row => row.node),
      el('div', { class: 'forge-attach-row' }, [confirmPick, startBook,
        onCancel ? el('button', { type: 'button', class: 'btn ghost small', text: t`取消`, onclick: onCancel }) : null]),
    ])
  }

  function matchesActorQuery(actor, query) {
    if (!query) return true
    const fields = [actor?.name, ...(Array.isArray(actor?.aliases) ? actor.aliases : [])]
    return fields.some(value => String(value ?? '').toLowerCase().includes(query))
  }

  function bucketActorsByGroup(list) {
    const buckets = new Map()
    for (const actor of list) {
      const raw = String(actor?.group ?? '').trim()
      const key = raw || '__ungrouped__'
      if (!buckets.has(key)) buckets.set(key, [])
      buckets.get(key).push(actor)
    }
    return [...buckets.entries()]
      .sort(([aKey], [bKey]) => {
        if (aKey === '__ungrouped__') return 1
        if (bKey === '__ungrouped__') return -1
        return aKey.localeCompare(bKey, 'zh-Hans-CN')
      })
      .map(([key, items]) => ({
        key,
        label: key === '__ungrouped__' ? t`未分组` : key,
        items,
      }))
  }

  function castPanel(playerActorId, actorIds, onChange, { disabled = false } = {}) {
    const pcs = state.actors.filter(a => a.kind === 'pc')
    const npcs = state.actors.filter(a => a.kind !== 'pc')
    const pickedNpcs = new Set(actorIds ?? [])
    const nameCounts = new Map()
    for (const a of state.actors) {
      const k = String(a?.name ?? '')
      nameCounts.set(k, (nameCounts.get(k) || 0) + 1)
    }
    const createForCast = kind => {
      if (!onCreateActor || disabled) return
      onCreateActor(kind, async saved => {
        if (!saved?.id) return
        const res = await api('/api/actors').catch(() => null)
        if (Array.isArray(res?.actors)) state.actors = res.actors
        else if (!state.actors.some(a => a.id === saved.id)) state.actors = [...state.actors, saved]
        if (saved.kind === 'pc') onChange({ playerActorId: saved.id, actorIds: [...pickedNpcs] })
        else {
          const next = new Set(pickedNpcs)
          next.add(saved.id)
          onChange({ playerActorId, actorIds: [...next] })
        }
      })
    }

    const bodyEl = el('div', { class: 'forge-cast-body' })
    const clearBtn = el('button', {
      type: 'button',
      class: 'btn ghost small forge-cast-clear',
      text: t`清空筛选`,
      hidden: !state.castSearch,
      onclick: () => {
        state.castSearch = ''
        searchInput.value = ''
        clearBtn.hidden = true
        renderCastBody()
        searchInput.focus()
      },
    })
    const searchInput = el('input', {
      type: 'search',
      class: 'forge-cast-search',
      value: state.castSearch,
      placeholder: t`按名字或别名筛选人物卡`,
      'aria-label': t`按名字或别名筛选人物卡`,
      disabled,
    })
    searchInput.addEventListener('input', () => {
      state.castSearch = searchInput.value
      clearBtn.hidden = !state.castSearch
      renderCastBody()
    })

    const renderActorChip = (actor, { isSelected, onToggle }) => {
      const groupName = String(actor.group ?? '').trim()
      const duplicateName = (nameCounts.get(String(actor.name ?? '')) || 0) > 1
      const disambiguator = duplicateName
        ? (actor.aliases?.[0] || actor.summary || groupName || actor.id.slice(-4))
        : ''
      const titleParts = [groupName ? `[${groupName}]` : `[${t`未分组`}]`, actor.name, actor.summary || actor.identity].filter(Boolean)
      return el('button', {
        type: 'button',
        class: `chip${isSelected ? ' on' : ''}`,
        disabled,
        'data-actor-id': actor.id,
        'data-actor-group': groupName,
        title: `${titleParts.join(' · ')} (${actor.id})`,
        onclick: () => onToggle(actor),
      }, [
        el('span', { text: actor.name }),
        disambiguator ? el('span', { class: 'forge-cast-chip-meta', text: disambiguator }) : null,
      ].filter(Boolean))
    }

    const renderGroupSections = (prefix, list, { query, isSelected, onToggle }) => {
      const buckets = bucketActorsByGroup(list)
      return buckets.map(bucket => {
        const collapseKey = `${prefix}:${bucket.key}`
        const collapsed = !query && state.castCollapsed.has(collapseKey)
        const selectedInBucket = bucket.items.filter(isSelected).length
        return el('div', {
          class: `forge-cast-subgroup${collapsed ? ' collapsed' : ''}`,
          'data-group-key': collapseKey,
        }, [
          el('button', {
            type: 'button',
            class: 'forge-cast-subgroup-head',
            'aria-expanded': String(!collapsed),
            onclick: () => {
              if (state.castCollapsed.has(collapseKey)) state.castCollapsed.delete(collapseKey)
              else state.castCollapsed.add(collapseKey)
              renderCastBody()
            },
          }, [
            el('span', { class: 'forge-cast-subgroup-caret', 'aria-hidden': 'true', text: collapsed ? '▸' : '▾' }),
            el('span', { class: 'forge-cast-subgroup-title', text: bucket.label }),
            el('span', { class: 'forge-cast-subgroup-count', text: selectedInBucket ? t`已选 ${selectedInBucket}/${bucket.items.length}` : String(bucket.items.length) }),
          ]),
          collapsed
            ? null
            : el('div', { class: 'forge-cast-picks' }, bucket.items.map(actor => renderActorChip(actor, {
              isSelected: isSelected(actor),
              onToggle,
            }))),
        ].filter(Boolean))
      })
    }

    const renderCastBody = () => {
      const q = state.castSearch.trim().toLowerCase()
      const filteredPcs = pcs.filter(actor => matchesActorQuery(actor, q))
      const filteredNpcs = npcs.filter(actor => matchesActorQuery(actor, q))
      const visibleIds = new Set([...filteredPcs, ...filteredNpcs].map(a => a.id))
      const hiddenSelectedCount = (playerActorId && !visibleIds.has(playerActorId) ? 1 : 0)
        + [...pickedNpcs].filter(id => !visibleIds.has(id)).length
      const modeHint = playerActorId || pickedNpcs.size
        ? t`已选人物卡将保留原人物卡 ID 带入本剧；未点选但剧情需要的新角色仍由 AI 补充。`
        : t`未选任何人物卡：由 AI 按想法创作全部角色。`

      bodyEl.replaceChildren(
        ...[
          el('div', { class: 'forge-cast-group' }, [
            el('div', { class: 'forge-cast-head' }, [
              el('span', { class: 'forge-cast-label', text: t`我扮演谁（主角 PC）` }),
              !disabled && onCreateActor ? el('button', {
                type: 'button',
                class: 'btn ghost small',
                text: t`+ 新建主角卡`,
                onclick: () => createForCast('pc'),
              }) : null,
            ].filter(Boolean)),
            el('div', { class: 'forge-cast-picks' }, [
              el('button', {
                type: 'button',
                class: `chip${!playerActorId ? ' on' : ''}`,
                disabled,
                text: t`默认身份（随故事设定）`,
                title: t`不使用独立主角卡，按你在设定里选定的身份/性别开场`,
                onclick: () => onChange({ playerActorId: '', actorIds: [...pickedNpcs] }),
              }),
            ]),
            ...(!pcs.length
              ? [el('p', { class: 'hint', text: t`人物库里还没有「玩家主角 (PC)」卡：可直接点右上方新建主角卡，或在左侧「人物」页把现有人物切换为 PC。` })]
              : filteredPcs.length
                ? renderGroupSections('pc', filteredPcs, {
                  query: q,
                  isSelected: actor => playerActorId === actor.id,
                  onToggle: actor => onChange({ playerActorId: playerActorId === actor.id ? '' : actor.id, actorIds: [...pickedNpcs] }),
                })
                : [el('p', { class: 'hint', text: t`当前筛选下没有匹配的主角卡。` })]),
          ]),
          el('div', { class: 'forge-cast-group' }, [
            el('div', { class: 'forge-cast-head' }, [
              el('span', { class: 'forge-cast-label', text: t`同场 NPC / 同伴` }),
              !disabled && onCreateActor ? el('button', {
                type: 'button',
                class: 'btn ghost small',
                text: t`+ 新建 NPC`,
                onclick: () => createForCast('npc'),
              }) : null,
            ].filter(Boolean)),
            ...(!npcs.length
              ? [el('p', { class: 'hint', text: t`暂无独立 NPC 人物卡：可直接点右上方新建，或直接交由 AI 创作。` })]
              : filteredNpcs.length
                ? renderGroupSections('npc', filteredNpcs, {
                  query: q,
                  isSelected: actor => pickedNpcs.has(actor.id),
                  onToggle: actor => {
                    const next = new Set(pickedNpcs)
                    if (next.has(actor.id)) next.delete(actor.id)
                    else next.add(actor.id)
                    onChange({ playerActorId, actorIds: [...next] })
                  },
                })
                : [el('p', { class: 'hint', text: t`当前筛选下没有匹配的同伴人物卡。` })]),
          ]),
          hiddenSelectedCount
            ? el('p', { class: 'hint forge-cast-hidden-note', text: t`已有 ${hiddenSelectedCount} 位已选人物卡因当前筛选暂未显示，其 ID 选择已保留（清空筛选可查看）。` })
            : null,
          el('p', { class: 'hint', text: modeHint }),
        ].filter(Boolean),
      )
    }

    renderCastBody()
    return el('div', { class: 'forge-cast' }, [
      el('div', { class: 'forge-cast-toolbar' }, [searchInput, clearBtn]),
      bodyEl,
    ])
  }

  // ─── Home ─────────────────────────────────────────────────────────────
  // ─── 从小说开始 ───────────────────────────────────────────────────────
  // A card made from a whole novel (plans/18). The novel is read the way 世界书 → 从小说抽取 reads one (the same
  // one: there is one at a time), then its 梗概 is written; the draft begins with the 梗概 and the 名录 as what the
  // guide reads, and the book's entries beside it. A worldbook kept here can be begun from as well.
  function pollNovel() {
    clearTimeout(state.novelPoll)
    if (!state.novelOpen || state.draft || !state.novel?.novel?.job || !dialog.open) return
    state.novelPoll = setTimeout(async () => {
      const data = await api('/api/novel').catch(() => null)
      // The 梗概 being typed in is not drawn over: only what the reading changes is taken.
      if (data && state.novelOpen && !state.draft) {
        state.novel = data
        redrawHome()
      }
      pollNovel()
    }, 2000)
  }

  const novelCall = (path, options) => guard(async () => {
    state.novel = await api(`/api/novel${path}`, options)
    redrawHome()
    pollNovel()
  })()

  const openNovel = guard(async () => {
    state.novel = await api('/api/novel')
    // 用哪个模型读: the 辅助模型, the default and the one picked last, up front.
    state.readPick = await readModelContext(api)
    state.novelOpen = true
    redrawHome()
    pollNovel()
  })

  function closeNovel() {
    state.novelOpen = false
    clearTimeout(state.novelPoll)
    redrawHome()
  }

  /** A draft begun from a book: the novel that was read ('novel'), or a worldbook kept here ({ bookId }). */
  const startFrom = guard(async (source, books = state) => {
    const draft = await api('/api/forge', { method: 'POST', body: { text: state.idea.trim(), model: state.homeModel, options: state.options, references: state.references, actorIds: state.actorIds, playerActorId: state.playerActorId, worldbookIds: books.worldbookIds, referenceBookIds: books.referenceBookIds, source } })
    state.idea = ''
    state.ideas = []
    state.references = []
    state.actorIds = []
    state.playerActorId = ''
    state.worldbookIds = []
    state.referenceBookIds = []
    state.homeReading = ''
    state.novelOpen = false
    state.bookPick = null
    clearOriginalOpening()
    state.cross = null
    clearTimeout(state.novelPoll)
    apply(draft)
  })

  function toggleBookPick() {
    state.bookPick = !state.bookPick
    redrawHome()
  }

  function novelHome() {
    const novel = state.novel?.novel
    const head = el('div', { class: 'forge-novel-head' }, [
      el('button', { type: 'button', class: 'btn ghost small', text: t`← 返回`, onclick: closeNovel }),
      // From 穿书: one more book for its list, not a card of its own.
      el('h3', { class: 'forge-hero', text: state.cross ? t`读一本书，加进穿书` : t`从小说开始` }),
    ])
    if (!novel) {
      return el('div', { class: 'forge-home' }, [head, el('div', { class: 'book-novel' }, [
        el('p', { text: state.cross
          ? t`把一部小说整本读完，存成世界书，加进穿书的书单。先一段一段读，记下人物、地点、势力、物品、设定和发生过的大事，再写一份全书梗概：穿书卡每轮靠梗概知道这本书讲什么。`
          : t`把一部小说整本读完，照着它做一张卡。原文不会每轮都发给向导：先一段一段读，记下人物、地点、势力、物品、设定和发生过的大事，再写一份全书梗概，向导照着梗概和你聊。` }),
        el('p', { class: 'hint', text: t`选一个文本文件（txt、md，UTF-8 和 GBK 都认，最多 1000 万字）。选了只是切好段、估出用量，点「开始抽取」才发送。Word 和 PDF 先另存成 txt。` }),
        el('p', { class: 'hint', text: t`小说的内容只用于自己玩。做出来的卡要公开发布，先确认原作允许。` }),
        readModelPicker(el, state.readPick, state.readPick?.last, ref => {
          rememberReadModel(api, state.readPick, ref)
          redrawHome()
        }, { fallback: state.readPick?.main, note: t`读书的请求多，挑个便宜快的就行；写卡用的模型在右上角，和这个分开。选了文件后照它估用量，读的时候也能换。` }),
        novelPick(el, guard, async file => novelCall('', { method: 'POST', body: await novelFile(file) })),
      ])])
    }
    const busy = Boolean(novel.job)
    const top = novelTop(el, novel, {
      limit: n => novelCall('', { method: 'PUT', body: { limit: n } }),
      model: ref => {
        rememberReadModel(api, state.readPick, ref)
        return novelCall('', { method: 'PUT', body: { model: ref } })
      },
      parallel: n => novelCall('', { method: 'PUT', body: { parallel: n } }),
      auto: on => novelCall('', { method: 'PUT', body: { auto: on } }),
      run: () => novelCall('/run', { method: 'POST' }),
      redo: list => novelCall('/run', { method: 'POST', body: { redo: list } }),
      runAll: guard(async () => {
        await api('/api/novel', { method: 'PUT', body: { limit: 0 } })
        await novelCall('/run', { method: 'POST' })
      }),
      stop: guard(async () => {
        await api('/api/novel/stop', { method: 'POST' })
        await novelCall('')
      }),
      drop: () => novelCall('', { method: 'DELETE' }),
    }, { pick: state.readPick })
    const digest = novelDigest(el, novel, {
      write: () => novelCall('/digest', { method: 'POST' }),
      keep: value => novelCall('', { method: 'PUT', body: { digest: value } }),
    }, t`向导照着它和你聊、定方案。先看一眼，不对的地方直接改`)
    const ready = novel.stage === 'ready' && novel.entries.length > 0
    const idea = el('textarea', { class: 'forge-idea', rows: 2, placeholder: t`想做成什么样的卡？可以不写，向导会先问你想怎么玩、从哪里开始`, oninput: () => (state.idea = idea.value) })
    idea.value = state.idea
    return el('div', { class: 'forge-home' }, [
      head,
      top,
      novel.stage === 'reading' && !busy ? el('p', { class: 'hint forge-novel-note', text: t`不想让后面的剧情进这张卡（比如故事只到某一章为止）：把上面的「只读前几段」填到那里，后面的内容向导就看不到。` }) : null,
      digest,
      // 穿书: the book read is kept as a worldbook (the next one read would take its place) and joins the list.
      ready && state.cross ? el('div', { class: 'book-novel' }, [
        el('div', { class: 'forge-start' }, [
          el('span', { class: 'hint', text: novel.digest ? t`存成一本世界书（记下的 ${novel.entries.length} 个条目和梗概），加进穿书的书单。` : t`还没有梗概：穿书卡每轮靠梗概知道这本书讲什么，建议先写梗概。` }),
          el('button', { type: 'button', class: novel.digest ? 'btn primary' : 'btn', disabled: busy, text: t`存成世界书，加进穿书`, onclick: () => addReadNovel() }),
        ]),
      ]) : ready ? el('div', { class: 'book-novel' }, [
        idea,
        el('div', { class: 'forge-start' }, [
          el('span', { class: 'hint', text: novel.digest ? t`记下的 ${novel.entries.length} 个条目会跟着这张卡。右上角可以换写卡用的模型。` : t`还没有梗概：向导只看得到名字的清单，建议先写梗概。` }),
          el('button', { type: 'button', class: novel.digest ? 'btn primary' : 'btn', disabled: busy, text: t`照这部小说开始聊`, onclick: () => startFrom('novel') }),
        ]),
      ]) : null,
    ].filter(Boolean))
  }

  /**
   * 书里的内容带到哪一段为止: for a card made from a novel read here, how far into the book the card goes. What the
   * book has past that point is neither given to the writer nor put into the card. null for a card with no such book.
   */
  function sourceRow(draft) {
    if (draft.source?.from === 'crossbook') return crossbookRow(draft)
    if (!draft.source) return null
    const stretches = draft.source.stretches
    const until = draft.source.until || 0
    const pick = stretches?.length ? el('select', { 'aria-label': t`书里的内容带到哪一段为止`, disabled: Boolean(draft.job), onchange: guard(async () => apply(await api(`/api/forge/${draft.id}`, { method: 'PUT', body: { sourceUntil: Number(pick.value) } }))) }, [
      el('option', { value: '0', text: t`全书（读过的 ${stretches.length} 段都带上）`, selected: !until }),
      ...stretches.slice(0, -1).map((title, i) => el('option', { value: String(i + 1), text: title ? t`到第 ${i + 1} 段为止：${title}` : t`到第 ${i + 1} 段为止`, selected: until === i + 1 })),
    ]) : null
    return el('div', { class: 'forge-source-row' }, [
      pick ? el('label', {}, [el('b', { text: t`书里的内容带到哪一段为止` }), pick]) : null,
      pick ? el('p', { class: 'hint', text: until
        ? t`这一段之后才出现的人物、地点和事件不进这张卡，写卡时也不给向导看；前后都出现的，只留到这一段为止记下的内容。`
        : t`故事只演书的前一部分时，选到那一部分结束的地方：后面的剧情就不会进这张卡，模型也不会提前说出来。` }) : null,
      bookTierRow(draft),
    ].filter(Boolean))
  }

  /**
   * 从小说开始: how much of the book's entries go into the card when it is saved (精简 / 标准 / 详细), and what that
   * comes to. The guide writes from all of them whatever this says.
   */
  function bookTierRow(draft) {
    const tier = draft.source.tier || 'full'
    const numbers = draft.source.tiers?.[tier]
    const setTier = guard(async each => apply(await api(`/api/forge/${draft.id}`, { method: 'PUT', body: { sourceTier: each } })))
    return el('div', { class: 'forge-book-tier' }, [
      el('b', { text: t`书里的条目带多少进卡` }),
      tierButtons(el, tier, setTier, { disabled: Boolean(draft.job), label: t`书里的条目带多少进卡`, titles: BOOK_TIER_HINTS }),
      el('p', { class: 'hint', text: BOOK_TIER_HINTS[tier] }),
      numbers ? el('p', { class: 'hint', text: t`这一档：带上 ${count(numbers.entries)} 条、${count(numbers.entryChars)} 字（约 ${count(numbers.entryTokens)} token），排在向导写的后面，提到名字时才发，和向导写的重名的不带。一轮大约 ${count(numbers.eachTokens * TYPICAL_HITS)} token，提到的名字多时最多约 ${count(numbers.eachTokens * MOST_HITS)} token。` }) : null,
    ].filter(Boolean))
  }
  const BOOK_TIER_HINTS = {
    lean: t`精简：只带主要人物和最要紧的势力、地点、设定，每条截到 200 字。`,
    standard: t`标准：按出场多少带上一百多条，事件只留主线，每条截到 500 字。`,
    full: t`详细：书里记下的条目全部原样带上。`,
  }

  // ─── 穿书 ─────────────────────────────────────────────────────────────
  // A card from several novels, the player crossing between their worlds (server/forge/crossbook.mjs). Each book is
  // a worldbook kept here (read by 从小说抽取, here or in 世界书); each goes into the card at a detail picked for it,
  // and what that comes to is shown as the picks change. state.cross: { picks: [{ bookId, tier }], books (the
  // worldbooks to pick from), summary (the server's numbers for the picks, in their order), adding }.
  const count = n => Number(n ?? 0).toLocaleString()

  const openCross = guard(async () => {
    const books = await api('/api/worldbooks')
    state.cross = { picks: [], books: books.filter(book => book.entries > 0), summary: null, adding: '' }
    state.novelOpen = false
    state.bookPick = null
    redrawHome()
  })

  function closeCross() {
    state.cross = null
    redrawHome()
  }

  /** The numbers for the books picked, from the server (each book at every detail): asked again when the list changes. */
  // Only the latest asking counts: two books added quickly, the answer for one must not land after the one for both.
  let measuring = 0
  const crossMeasure = async () => {
    const cross = state.cross
    if (!cross) return
    const asked = ++measuring
    const picks = cross.picks.map(pick => ({ ...pick }))
    const summary = picks.length ? await api('/api/forge/crossbook', { method: 'POST', body: { books: picks } }) : null
    if (asked !== measuring || state.cross !== cross) return
    cross.summary = summary
    redrawHome()
  }

  /** A book into the list; one the server cannot measure (gone, nothing usable in it) is taken out again. */
  const crossAdd = guard(async bookId => {
    const cross = state.cross
    if (!bookId) return toast(t`先选一本`)
    if (cross.picks.some(pick => pick.bookId === bookId)) return toast(t`这本已经在书单里了`)
    if (cross.picks.length >= MAX_CROSSBOOKS) return toast(t`穿书最多选 ${MAX_CROSSBOOKS} 本`)
    cross.picks.push({ bookId, tier: 'standard' })
    cross.adding = ''
    try {
      await crossMeasure()
    } catch (error) {
      cross.picks = cross.picks.filter(pick => pick.bookId !== bookId)
      redrawHome()
      await crossMeasure().catch(() => {})
      throw error
    }
  })

  /** The novel just read, as a worldbook of its own (it would be gone when the next one is read), into the list. */
  const addReadNovel = guard(async () => {
    const saved = await api('/api/novel/save', { method: 'POST', body: {} })
    // Its notes and 梗概 are in the worldbook now: the next 读一本新的 starts on a new book, not on this one again.
    state.novel = await api('/api/novel', { method: 'DELETE' })
    toast(t`已存成世界书「${saved.name}」`)
    state.novelOpen = false
    clearTimeout(state.novelPoll)
    state.cross.books = (await api('/api/worldbooks')).filter(book => book.entries > 0)
    crossAdd(saved.id)
  })

  /** The numbers under the list: what goes every turn, what a turn of chat comes to, what the card holds. */
  function crossTotals(books, listTokens) {
    const totals = crossbookTotals(books, listTokens)
    return el('div', { class: 'forge-cross-totals' }, [
      el('p', {}, [el('b', { text: t`每轮都带：` }), el('span', { text: t`约 ${count(totals.constantTokens)} token（书目，加上玩家当前所在那本书的梗概）` })]),
      el('p', {}, [el('b', { text: t`一轮大约：` }), el('span', { text: t`约 ${count(totals.typicalTokens)} token；对话里提到的名字多时，最多约 ${count(totals.mostTokens)} token（不算预设、角色描述和聊天记录）` })]),
      el('p', {}, [el('b', { text: t`卡里一共：` }), el('span', { text: t`书里的 ${count(totals.entries)} 个条目，${count(totals.entryChars)} 字（约 ${count(totals.entryTokens)} token）。按名字触发，平时不占上下文` })]),
      totals.typicalTokens > 20_000 ? el('p', { class: 'forge-cross-warn', text: t`一轮带的偏多：上下文小的模型可能装不下。把条目长的那本调成「标准」或「精简」。` }) : null,
      totals.cut ? el('p', { class: 'forge-cross-warn', text: t`几本书的条目加起来超过一张卡能装的，每本平均分，少带 ${count(totals.cut)} 条。想都带上，把条目多的那本调低一档。` }) : null,
    ])
  }

  /** One book's row: its name, its detail, and what that detail comes to. */
  function tierRow(book, tier, onTier, { disabled = false, onDrop = null } = {}) {
    const numbers = book.tiers?.[tier]
    return el('li', { class: 'forge-cross-book' }, [
      el('div', { class: 'forge-cross-name' }, [
        el('b', { text: t`《${book.name}》` }),
        book.count ? el('span', { class: 'hint', text: t`记了 ${count(book.count)} 条` }) : null,
        onDrop ? el('button', { type: 'button', class: 'btn ghost small', text: t`去掉`, disabled, onclick: onDrop }) : null,
      ]),
      tierButtons(el, tier, onTier, { disabled, label: t`《${book.name}》带多少` }),
      numbers ? el('p', { class: 'hint', text: t`${TIER_HINTS[tier]}。梗概约 ${count(numbers.digestChars)} 字，带上 ${count(numbers.entries)} 条、${count(numbers.entryChars)} 字。` }) : null,
    ])
  }

  function crossHome() {
    const cross = state.cross
    const head = el('div', { class: 'forge-novel-head' }, [
      el('button', { type: 'button', class: 'btn ghost small', text: t`← 返回`, onclick: closeCross }),
      el('h3', { class: 'forge-hero', text: t`穿书` }),
    ])
    const summary = cross.summary
    const rows = cross.picks.map((pick, i) => {
      const book = summary?.books[i] ?? { name: cross.books.find(item => item.id === pick.bookId)?.name ?? '…', count: 0 }
      return tierRow(book, pick.tier, tier => {
        pick.tier = tier
        redrawHome()
      }, { onDrop: () => {
        cross.picks.splice(i, 1)
        crossMeasure().catch(error => toast(error.message))
      } })
    })
    const left = cross.books.filter(book => !cross.picks.some(pick => pick.bookId === book.id))
    const choose = el('select', { 'aria-label': t`选一本世界书`, onchange: event => (cross.adding = event.target.value) }, [
      el('option', { value: '', text: left.length ? t`选一本读过的小说（世界书）…` : cross.picks.length ? t`应用里没有别的世界书了` : t`还没有读过的小说：点右边「读一本新的」` }),
      ...left.map(book => el('option', { value: book.id, text: t`${book.name}（${book.entries} 条）`, selected: cross.adding === book.id })),
    ])
    const idea = el('textarea', { class: 'forge-idea', rows: 2, placeholder: t`想怎么穿？比如：魂穿成第一本书里的炮灰配角，靠一枚玉佩在两本书之间来回。可以不写，向导会先问你`, oninput: () => (state.idea = idea.value) })
    idea.value = state.idea
    return el('div', { class: 'forge-home' }, [
      head,
      el('div', { class: 'book-novel' }, [
        el('p', { text: t`选几本读过的小说，做一张穿书卡：你作为外来者穿进书里，可以在这几本书的世界之间来回。每本书单独选带多少内容，下面算好每轮大概占多少上下文。` }),
        el('p', { class: 'hint', text: t`每本书都要先整本读过一遍（和「从小说开始」一样，一次读一本）。读过的存成了世界书，在下面直接选；新书点「读一本新的」。小说的内容只用于自己玩；做出来的卡要公开发布，先确认原作允许。` }),
      ]),
      rows.length ? el('ul', { class: 'forge-cross-list' }, rows) : null,
      cross.picks.length >= MAX_CROSSBOOKS ? null : el('div', { class: 'forge-attach-row' }, [
        choose,
        el('button', { type: 'button', class: 'btn small', text: t`加进来`, onclick: () => crossAdd(cross.adding) }),
        el('button', { type: 'button', class: 'btn ghost small', text: t`读一本新的`, title: t`选一个 txt，整本读完、写好梗概，再存成世界书加进来`, onclick: () => openNovel() }),
      ]),
      summary && cross.picks.length ? crossTotals(summary.books.map((book, i) => ({ ...book, tier: cross.picks[i]?.tier })), summary.listTokens) : null,
      cross.picks.length ? el('div', { class: 'book-novel' }, [
        idea,
        el('div', { class: 'forge-start' }, [
          el('span', { class: 'hint', text: cross.picks.length < 2 ? t`一本也能做，穿书一般选两本以上。开始后在方案页和打磨页还能改每本带多少。` : t`开始后在方案页和打磨页还能改每本带多少。右上角可以换写卡用的模型。` }),
          el('button', { type: 'button', class: 'btn primary', text: t`开始聊`, onclick: () => startFrom({ crossbook: cross.picks }) }),
        ]),
      ]) : null,
    ].filter(Boolean))
  }

  /** 穿书, on the plan and polish pages: each book's detail, for what is saved from now on. */
  function crossbookRow(draft) {
    const source = draft.source
    const setTier = guard(async (i, tier) => apply(await api(`/api/forge/${draft.id}`, { method: 'PUT', body: { crossbookTiers: { [i]: tier } } })))
    return el('div', { class: 'forge-source-row forge-cross' }, [
      el('b', { text: t`穿书：每本书带多少` }),
      el('ul', { class: 'forge-cross-list' }, source.books.map((book, i) => tierRow(book, book.tier, tier => setTier(i, tier), { disabled: Boolean(draft.job) }))),
      crossTotals(source.books, source.listTokens),
      el('p', { class: 'hint', text: t`保存时照这里写进卡：书目和玩家当前所在那本书的梗概每轮都带，换了书梗概跟着换；书里的条目排在向导写的后面，提到名字时才发给模型，和向导写的重名的不带。` }),
    ])
  }

  function clearOriginalOpening() {
    const previous = state.originalOpening
    state.originalOpening = null
    state.originalSearch = null
    if (previous) void api('/api/original-books/' + encodeURIComponent(previous.bookId) + '/opening/cancel',
      { method: 'POST', body: { previewId: previous.previewId } }).catch(() => {})
  }

  function closeOriginalPage(search) {
    if (search) state.originalSearch = search
    state.originalPage?.dispose()
    state.originalPage = null
    redrawHome()
    $('original-opening-open')?.focus()
  }

  function openOriginalPage() {
    state.originalPage = createOpeningPage({
      bookId: state.originalSearch?.bookId ?? state.originalOpening?.bookId,
      query: state.originalSearch?.query ?? state.originalOpening?.query ?? state.idea.slice(0, 500),
      onBack: closeOriginalPage,
      onUse: opening => {
        clearOriginalOpening()
        state.originalOpening = opening
        closeOriginalPage()
      },
    })
    redrawHome()
    view.main.scrollTop = 0
    state.originalPage.node.querySelector('button')?.focus()
  }

  function homeView() {
    if (state.originalPage) return state.originalPage.node
    if (state.novelOpen) return novelHome()
    if (state.cross) return crossHome()
    const bookRow = state.bookPick ? worldbooksPanel(state, selection => {
      Object.assign(state, selection)
      toggleBookPick()
    }, { onCancel: toggleBookPick, onStartBook: state.originalOpening ? null : id => startFrom({ bookId: id }, { worldbookIds: [], referenceBookIds: [] }) }) : null
    const pickedBooks = worldbooksSummary(state)
    const idea = el('textarea', {
      class: 'forge-idea',
      rows: 3,
      placeholder: t`比如：雨夜便利店里遇到的神秘女孩，氛围安静一点`,
      oninput: () => (state.idea = idea.value),
      onkeydown: event => {
        if (sendsOnEnter(event)) {
          event.preventDefault()
          start()
        }
      },
    })
    idea.value = state.idea
    const drafts = state.list.map(d =>
      el('li', { onclick: () => openDraft(d.id) }, [
        el('div', { class: 'item-main' }, [
          el('div', { class: 'item-title' }, [d.title, d.busy ? el('span', { class: 'busy-dot', title: t`正在写` }) : null]),
          el('div', { class: 'item-sub', text: t`${STAGE_TEXT[d.stage] ?? d.stage} · 聊了 ${d.rounds} 轮 · ${ago(d.updatedAt)}` }),
        ]),
        el('button', { type: 'button', class: 'btn ghost small danger', text: t`删除`, onclick: event => { event.stopPropagation(); removeDraft(d) } }),
      ]),
    )
    const fill = text => {
      state.idea = idea.value = text
      idea.focus()
    }
    const study = state.references.filter(item => item.structure).map(item => studyRow(item, { change: changeHomeMode, take: takeStructure }))
    const attached = state.references.length ? el('div', { class: 'ce-refs' }, referenceChips(el, state.references, { open: toggleHomeReading, drop: dropHomeReference, studied: true })) : null
    const reading = state.references.find(item => item.id === state.homeReading)
    if (attached) idea.placeholder = t`想怎么用这些资料？也可以不写，向导读完会问你`
    const kinds = optionsPanel(state.options, next => {
      const kindBefore = exampleKind(state.options)
      state.options = next
      if (exampleKind(next) !== kindBefore) state.examples = null
      redrawHome()
    }, { hasPlayerActor: Boolean(state.playerActorId) })
    const ideas = state.ideas.length
      ? state.ideas.map(item => el('button', { type: 'button', class: 'forge-idea-card', onclick: () => fill(t`${item.title}：${item.pitch}`) }, [
          el('b', { text: item.title }),
          el('span', { text: item.pitch }),
          item.tags.length ? el('span', { class: 'chips' }, item.tags.map(tag => el('span', { class: 'chip quiet', text: tag }))) : null,
        ]))
      : [
          ...(state.examples = state.examples ?? (drawExamples(exampleKind(state.options)))).map(text => el('button', { type: 'button', class: 'chip', text, onclick: () => fill(text) })),
          el('button', { type: 'button', class: 'chip quiet', text: t`换一批`, title: t`从现成的例子里另抽几个`, onclick: () => {
            state.examples = drawExamples(exampleKind(state.options), state.examples)
            redrawHome()
          } }),
        ]
    return el('div', { class: 'forge-home' }, [
      el('h3', { class: 'forge-hero', text: t`想要一个什么样的故事？` }),
      el('p', { class: 'forge-lead', text: t`一句话就够。说不清楚也没关系：向导会一轮轮给你几个具体的选择，每个选项都附一句试读，凭感觉挑，慢慢就聊清楚了。` }),
      el('details', { class: 'forge-kind', open: state.actorsOpen !== false || Boolean(state.playerActorId || state.actorIds.length), ontoggle: event => (state.actorsOpen = event.target.open) }, [
        el('summary', {}, [el('span', { text: t`带入已有人物卡（主角 PC 与同伴 NPC）` }), el('span', { class: 'hint', text: castSummary(state.playerActorId, state.actorIds) })]),
        castPanel(state.playerActorId, state.actorIds, ({ playerActorId, actorIds }) => {
          state.playerActorId = playerActorId
          state.actorIds = actorIds
          state.options = settlePicks(state.options, state.options, { hasPlayerActor: Boolean(playerActorId) })
          redrawHome()
        }),
      ]),
      el('details', { class: 'forge-kind', open: state.optionsOpen !== false, ontoggle: event => (state.optionsOpen = event.target.open) }, [
        el('summary', {}, [el('span', { text: t`故事设定` }), el('span', { class: 'hint', text: optionsSummary(state.options) })]),
        kinds,
      ]),
      idea,
      attached,
      study.length ? el('div', { class: 'forge-study-list' }, study) : null,
      // A card it only studies: what the model gets of it, not the card's text.
      reading ? el('div', { class: 'ce-ref-text' }, el('pre', { text: reading.structure && reading.mode !== 'content' && reading.brief ? reading.brief : reading.text })) : null,
      // Where the card can start from besides an idea: a file (read to 60 000 characters), a whole novel, a worldbook
      // kept here, several novels to cross between.
      el('div', { class: 'forge-sources' }, [
        el('p', { class: 'forge-sources-head' }, [el('span', { text: t`从资料开始` }), el('span', { class: 'hint', text: t`可选，也可以只写一句话` })]),
        el('div', { class: 'forge-source-grid' }, [
          sourceTile('file', t`附文件`, t`设定、大纲、别人的卡，向导照着聊、照着写（只读前 6 万字；别人的卡默认只学结构）`, () => view.file.click()),
          sourceTile('novel', t`从小说开始`, t`整本小说读完再做卡，最多 1000 万字`, () => openNovel()),
          sourceTile('book', t`用已有的世界书`, t`选择创作时参考的世界书，以及新故事默认挂载的世界书`, toggleBookPick),
          sourceTile('cross', t`穿书`, t`选几本读过的小说，在它们的世界之间穿越`, () => openCross()),
          createOpeningPage ? sourceTile('book', state.originalOpening ? t`更换原作起点` : t`从原作图谱开局`, t`选择原作里的身份和事件时点`, openOriginalPage, 'original-opening-open') : null,
          openOriginal ? sourceTile('novel', t`导入原作`, t`导入或查看用于关系图谱的原文`, () => openOriginal(() => dialog.close()), 'original-open') : null,
        ].filter(Boolean)),
      ]),
      state.originalOpening ? el('div', { class: 'forge-original-opening', 'data-forge-original-opening': '' }, [
        el('span', { text: [state.originalOpening.name, state.originalOpening.label, state.originalOpening.player].join(' · ') }),
        el('button', { type: 'button', class: 'btn ghost small', text: t`移除原作起点`, onclick: () => {
          clearOriginalOpening()
          redrawHome()
        } }),
      ]) : null,
      bookRow,
      pickedBooks ? el('p', { class: 'hint', text: pickedBooks }) : null,
      state.originalOpening && (pickedBooks || bookRow)
        ? el('p', { class: 'hint', text: t`原作模式按已发布图谱的可见范围使用普通世界书条目。` }) : null,
      el('div', { class: 'forge-ideas-head' }, [
        el('span', { class: 'hint', text: state.ideas.length ? t`点一个填进上面，可以再改` : t`没想好？` }),
        el('span', { class: 'row' }, [
          el('button', { type: 'button', class: 'btn small', disabled: state.ideasBusy, text: state.ideasBusy ? t`正在想…` : state.ideas.length ? t`换一批` : t`给我灵感`, title: t`按随机抽的舞台、关系和转折，想几张卡的点子`, onclick: () => inspire() }),
          el('button', { type: 'button', class: 'btn small', disabled: state.cicaBusy, text: state.cicaBusy ? t`Cica 在想…` : t`交给 Cica`, title: t`让 Cica 随便想一个，填进上面的输入框，可以再改`, onclick: () => askCica() }),
        ]),
      ]),
      el('div', { class: `forge-ideas${state.ideas.length ? ' cards' : ''}` }, ideas),
      el('div', { class: 'forge-start' }, [el('span', { class: 'hint', text: t`右上角可以换模型。写卡要动脑筋，强一点的模型效果更好。` }), el('button', { type: 'button', class: 'btn primary', disabled: Boolean(state.bookPick), text: t`开始聊`, onclick: () => start() })]),
      drafts.length ? el('h4', { class: 'forge-h', text: t`继续创作` }) : null,
      drafts.length ? el('ul', { class: 'forge-drafts' }, drafts) : null,
    ])
  }

  // ─── 聊想法 ───────────────────────────────────────────────────────────
  function threadView(draft) {
    const items = []
    draft.rounds.forEach((round, i) => {
      const last = i === draft.rounds.length - 1
      items.push(youBubble(round.user, i === 0))
      if (round.assistant) items.push(sayBlock(round.assistant, last && !draft.job && draft.stage === 'discuss'))
    })
    const last = draft.rounds.at(-1)
    if (draft.job) items.push(busyBlock(draft))
    else if (draft.error) items.push(errorBlock(draft.error))
    else if (!last.assistant) items.push(errorBlock({ message: t`这一轮还没有回复。` }))
    if (draft.stage === 'plan' && draft.job?.kind === 'discuss') items.push(el('p', { class: 'hint', text: t`方案会在这一轮聊完后保留。` }))
    // 出三版来挑: the outlines come here, where they were asked for. Once one is a plan, they are on the plan page.
    if (draft.planOptions.length && !draft.job && draft.stage === 'discuss') items.push(planOptions(draft))
    return el('div', { class: 'forge-thread' }, items)
  }

  function youBubble(user, first) {
    const parts = []
    if (!first) for (const pick of user.picks) parts.push(el('div', { class: 'forge-picked' }, [el('span', { class: 'q', text: pick.title }), el('span', { class: 'a', text: pick.delegate ? t`你来定` : pick.custom ? t`都不是：${pick.custom}` : pick.labels.join(t`、`) })]))
    if (user.text) parts.push(el('p', { text: user.text }))
    return el('div', { class: 'forge-you' }, parts)
  }

  function sayBlock(assistant, live) {
    const paragraphs = assistant.reply.split(/\n+/).filter(Boolean).map(p => el('p', { text: p }))
    const questions = live ? assistant.questions.map(questionCard) : []
    const asked = !live && assistant.questions.length ? el('p', { class: 'forge-asked', text: t`问了：${assistant.questions.map(q => q.title).join(' · ')}` }) : null
    const note = live && assistant.unreadable ? el('p', { class: 'hint warn', text: t`这次回复的格式不完整，问题或草图没能读出来。可以点「换一组问题」重来。` }) : null
    const tools = live
      ? el('div', { class: 'forge-say-tools' }, [
          el('span', { class: 'forge-by', text: assistant.model }),
          el('button', { type: 'button', class: 'btn ghost small', text: t`换一组问题`, title: t`让向导重新回这一轮`, onclick: () => retry() }),
        ])
      : null
    return el('div', { class: 'forge-say' }, [el('div', { class: 'forge-voice' }, paragraphs), note, ...questions, asked, tools])
  }

  // The job's progress (the reply as it streams in, the plan's length so far)
  // changes on every poll. It is filled into this block in place: rebuilding the
  // page for it replayed every bubble's fade-in, so the page flickered.
  const isFillJob = job => Boolean(job && (job.kind === 'fill-bricks' || job.step === 'fill-bricks'))

  function busyBlock(draft) {
    const stop = el('button', { type: 'button', class: 'btn ghost small', text: t`停下`, onclick: () => stopJob() })
    const planLike = draft.job.kind === 'plan' || draft.job.kind === 'fill-bricks'
    const voice = planLike ? null : el('div', { class: 'forge-voice' })
    const label = document.createTextNode('')
    const working = el('p', { class: 'forge-working' }, [el('span', { class: 'dots' }), label])
    // A moving bar and the time it has taken: a plan's bar follows what is written of it, talk just moves.
    const fill = el('i')
    const bar = el('div', { class: `forge-progress${planLike ? '' : ' unknown'}` }, fill)
    const clock = el('span', { class: 'forge-clock' })
    state.busy = { voice, working, label, fill, clock, startedAt: draft.job.startedAt }
    fillBusy(draft.job)
    return el('div', { class: 'forge-say busy' }, [voice, working, el('div', { class: 'forge-progress-row' }, [bar, clock]), el('div', { class: 'forge-say-tools' }, [stop])])
  }

  function fillBusy(job) {
    const { voice, label, fill, clock } = state.busy
    if (clock) clock.textContent = elapsed(job.startedAt)
    const retryNote = job.retry ? t`（遇到限流，第 ${job.retry.attempt}/${job.retry.of} 次等待重试…）` : ''
    if (fill && (job.kind === 'plan' || job.kind === 'fill-bricks')) fill.style.width = `${Math.round(Math.min(95, 4 + (job.chars ?? 0) / 80))}%`
    if (isFillJob(job)) {
      const text = t`正在定向补全缺失的玩法积木${job.chars ? t`（已写 ${job.chars} 字）` : ''}…` + retryNote
      if (label.data !== text) label.data = text
      return
    }
    if (job.kind === 'plan') {
      const text = (job.more
        ? t`写到了模型单次输出的上限，正在从断开的地方接着写（第 ${job.more} 次${job.chars ? t`，已写 ${job.chars} 字` : ''}）。可以关掉窗口，回来再看。`
        : t`正在把聊过的内容写成创作方案${job.chars ? t`（已写 ${job.chars} 字）` : ''}，通常要一两分钟。可以关掉窗口，回来再看。`) + retryNote
      if (label.data !== text) label.data = text
      return
    }
    const paragraphs = job.partial ? job.partial.split(/\n+/).filter(Boolean) : []
    const shown = paragraphs.join('\n')
    if (voice && voice.dataset.shown !== shown) {
      voice.replaceChildren(...paragraphs.map(p => el('p', { text: p })))
      voice.dataset.shown = shown
    }
    const text = (paragraphs.length ? t`在想接下来问什么…` : t`向导在想…`) + retryNote
    if (label.data !== text) label.data = text
  }

  /** 1:23 since an ISO time. */
  function elapsed(iso) {
    const seconds = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000))
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
  }

  function errorBlock(error) {
    return el('div', { class: 'forge-error', ...(error.quotaExhausted ? { 'data-quota-exhausted': '1' } : {}) }, [
      el('p', { text: error.message }),
      el('div', { class: 'row' }, [el('button', { type: 'button', class: 'btn small', text: t`重试`, onclick: () => retry() })]),
      otherModel(error),
    ])
  }

  /**
   * 换个模型重写: another model for the failed step, this once (the draft keeps its own). Nothing is sent
   * until the button is clicked, and the line above it says what that would come to; never switched by itself.
   */
  function otherModel(error) {
    if (!error.kind || error.kind === 'avatar' || !state.draft) return null
    const choices = state.models.filter(m => m.id !== error.model)
    if (!choices.length) return null
    const id = state.draft.id
    // The failed model is in the key: a swapped model can fail with the very same message.
    const key = `${id}:${error.kind}:${error.model || ''}:${error.message}`
    if (state.retryPick.key !== key || !choices.some(m => m.id === state.retryPick.model)) state.retryPick = { key, model: '' }
    const pick = state.retryPick
    const line = el('p', { class: 'hint forge-other-cost' })
    const go = el('button', { type: 'button', class: 'btn small', text: t`换这个模型重写`, onclick: () => retry(pick.model) })
    const select = el('select', { class: 'forge-model', 'aria-label': t`换哪个模型重写这一步`, onchange: () => choose(select.value) }, [
      el('option', { value: '', text: t`换个模型…` }),
      ...choices.map(m => el('option', { value: m.id, selected: m.id === pick.model, text: `${m.group} · ${m.label}` })),
    ])
    const choose = async model => {
      pick.model = model
      go.disabled = !model
      line.textContent = model ? t`正在估算…` : t`这一步写坏了可以换个模型重写：只这一次用它，草稿的模型不变。`
      if (!model) return
      try {
        const estimate = await api(`/api/forge/${id}/retry?model=${encodeURIComponent(model)}`)
        if (pick.model !== model) return
        line.textContent = otherCost(estimate)
      } catch (failure) {
        if (pick.model === model) line.textContent = failure.message
      }
    }
    choose(pick.model)
    return el('div', { class: 'forge-other' }, [line, el('div', { class: 'row' }, [select, go])])
  }

  /** What a retry with another model would come to, as 换这个模型重写 says it. */
  function otherCost(estimate) {
    const lead = t`点了才发送，只这一步用 ${estimate.model}，草稿的模型不变。`
    if (estimate.input == null) return lead + t`这一步上次的用量没有记下，估不出要花多少。`
    const tokens = (estimate.input + estimate.output).toLocaleString()
    const money = estimate.cost == null ? t`（这个模型没有单价，估不出金额）` : t`，大约 $${estimate.cost.toFixed(3)}`
    return lead + (estimate.measured ? t`按这一步上次的用量，大约 ${tokens} token${money}。` : t`按这一步发出的内容和输出上限估算，最多大约 ${tokens} token${money}。`)
  }

  function pickOf(id) {
    if (!state.picks.has(id)) state.picks.set(id, { labels: new Set(), delegate: false, custom: '', other: false })
    return state.picks.get(id)
  }

  function questionCard(question) {
    const pick = pickOf(question.id)
    const card = el('section', { class: `forge-q ${question.kind}` })
    const paint = () => {
      for (const button of card.querySelectorAll('.forge-opt')) button.setAttribute('aria-pressed', String(pick.labels.has(button.dataset.label)))
      delegate.setAttribute('aria-pressed', String(pick.delegate))
      other.setAttribute('aria-pressed', String(pick.other))
      custom.hidden = !pick.other
      updateFoot()
    }
    const options = question.options.map(option =>
      el('button', {
        type: 'button',
        class: 'forge-opt',
        'data-label': option.label,
        onclick: () => {
          if (question.kind === 'multi') pick.labels.has(option.label) ? pick.labels.delete(option.label) : pick.labels.add(option.label)
          else pick.labels = pick.labels.has(option.label) ? new Set() : new Set([option.label])
          pick.delegate = false
          pick.other = false
          pick.custom = ''
          paint()
        },
      }, [
        el('b', { text: option.label }),
        option.detail ? el('span', { class: 'detail', text: option.detail }) : null,
        option.sample ? el('span', { class: 'sample', text: option.sample }) : null,
      ]),
    )
    const delegate = el('button', { type: 'button', class: 'chip', text: t`你来定`, title: t`交给向导挑最合适的`, onclick: () => { pick.delegate = !pick.delegate; pick.labels = new Set(); pick.other = false; paint() } })
    const other = el('button', { type: 'button', class: 'chip', text: t`都不是…`, onclick: () => { pick.other = !pick.other; pick.labels = new Set(); pick.delegate = false; paint(); if (pick.other) custom.focus() } })
    const custom = el('input', { type: 'text', class: 'forge-custom', placeholder: t`说说你想要的`, oninput: () => { pick.custom = custom.value.trim(); updateFoot() } })
    custom.value = pick.custom
    card.append(
      ...[
        el('header', {}, [el('h3', { text: question.title }), question.kind === 'multi' ? el('span', { class: 'tag', text: t`可多选` }) : null, question.kind === 'taste' ? el('span', { class: 'tag', text: t`凭感觉挑一段` }) : null]),
        question.why ? el('p', { class: 'why', text: question.why }) : null,
        el('div', { class: 'forge-opts' }, options),
        el('div', { class: 'forge-more' }, [delegate, other, custom]),
      ].filter(Boolean),
    )
    paint()
    return card
  }

  /** The picks as the server takes them; questions without an answer are left out. */
  function picksList() {
    const draft = state.draft
    const questions = draft?.rounds.at(-1)?.assistant?.questions ?? []
    return questions
      .map(q => {
        const pick = state.picks.get(q.id)
        if (!pick) return null
        const custom = pick.other ? pick.custom : ''
        if (!pick.labels.size && !pick.delegate && !custom) return null
        return { id: q.id, labels: [...pick.labels], delegate: pick.delegate, custom }
      })
      .filter(Boolean)
  }

  function updateFoot() {
    const draft = state.draft
    if (!draft) return
    const busy = Boolean(draft.job)
    const waiting = !draft.rounds.at(-1)?.assistant
    const picks = picksList().length
    const asked = draft.rounds.at(-1)?.assistant?.questions.length ?? 0
    view.pickCount.textContent = asked ? t`${picks} / ${asked} 个问题已选` : ''
    view.send.disabled = busy || waiting || (!picks && !view.composer.value.trim())
    view.toPlan.disabled = view.toPlans.disabled = busy || !draft.rounds.some(r => r.assistant)
    view.attach.disabled = view.attachPlan.disabled = busy
    view.investigator.hidden = draft.options.ruleSystem !== COC7
    view.investigator.textContent = draft.coc7Start ? t`编辑调查员` : t`创建调查员`
    view.toPlan.classList.toggle('ready', draft.brief.readiness >= 75)
    view.undo.hidden = draft.rounds.length < 2
    view.undo.disabled = busy
    view.composer.disabled = busy
    const notes = [...state.notes.values()].some(Boolean) || state.planText.trim()
    view.revise.disabled = busy || !notes
    view.revise.classList.toggle('primary', Boolean(notes))
    view.back.disabled = busy
    view.planText.disabled = busy
    // 定方案 → 状态栏与门面 → 动笔: once written, the main button goes back to the card; writing again is the quiet one.
    // Before the first writing, the plan's main button is the next step; writing straight away stays beside it.
    const card = draft.card
    const missingNames = (draft.missingBricks ?? []).map(brickLabel).join(t`、`)
    const looking = draft.stage === 'look'
    const onward = !looking && !card
    view.planText.hidden = looking
    view.back.hidden = view.attachPlan.hidden = looking
    view.lookBack.hidden = !looking
    view.lookBack.disabled = busy
    view.toLook.hidden = !onward
    view.toLook.disabled = busy
    view.toLook.classList.toggle('primary', onward && !notes)
    view.write.textContent = card?.writtenAt ? t`回到打磨` : card ? t`接着写` : onward ? t`直接开始写` : t`开始写这张卡`
    view.write.disabled = busy || Boolean(notes) || !draft.plan
    view.write.title = notes ? t`先点「让 AI 修改」处理意见，再动笔` : missingNames ? t`以下玩法积木还缺内容：${missingNames}` : onward ? t`跳过状态栏与门面，现在就写。写完也可以回来调` : ''
    view.write.classList.toggle('primary', !notes && !onward)
    view.rewriteAll.hidden = !card || looking
    view.rewriteAll.disabled = busy
    // 打磨: save, then talk to it or take the PNG.
    const savedId = card?.savedCardId
    view.save.textContent = savedId ? t`更新这个故事` : t`保存故事`
    view.save.disabled = busy || state.saving
    view.save.title = missingNames ? t`以下玩法积木还缺内容：${missingNames}` : ''
    view.chat.hidden = !savedId && draft.options.ruleSystem !== COC7
    view.chat.disabled = busy || state.saving
    view.chat.textContent = draft.options.ruleSystem === COC7
      ? savedId && !card.changedSinceSave ? t`开始调查` : t`保存并开始调查`
      : t`开始对话`
    view.rules.hidden = !savedId || !openRules
    view.rules.disabled = busy
    view.vn.hidden = !makeVisualNovel
    view.vn.disabled = busy || state.saving
    // The phone app's WebView saves no download: the link is left out there, as in 修改角色卡.
    view.png.hidden = !savedId || (document.documentElement.dataset.edition === 'android' && !saveDownload)
    if (savedId) {
      // The saved card as it is now: edits made in 修改角色卡 since are in it.
      view.png.href = `/api/cards/${savedId}/png?v=${encodeURIComponent(card.savedAt ?? '')}`
      view.png.download = `${draft.title}.png`
    }
    view.saved.textContent = !savedId ? '' : card.changedSinceSave ? t`已保存 ${ago(card.savedAt)}，之后的改动还没保存` : t`已保存 ${ago(card.savedAt)}`
    view.trial.hidden = !savedId || !openTrial
    view.trial.disabled = busy
    view.trial.title = card?.changedSinceSave
      ? t`试玩的是上次保存的卡，之后的改动不在里面；想试最新的，先点「更新这张卡」`
      : t`让模型替你玩几回合，查变量和格式，再挑抢话和出戏。点开不发送，开始试玩才花额度`
    view.toPlanBack.disabled = busy
  }

  // ─── 设定草图 ─────────────────────────────────────────────────────────
  /** `force`: rebuild even when the sketch is unchanged (to put back an item left unedited). */
  function renderSketch(force = false) {
    const draft = state.draft
    if (!draft) {
      view.sketch.replaceChildren()
      state.sketchShown = ''
      return
    }
    const brief = draft.brief
    // Only when the sketch changed: a rebuild replays every item's fade-in, and polls come every second.
    const key = JSON.stringify([draft.id, brief, draft.options, draft.playerActorId, draft.actorIds, state.actors.length, draft.greetingCount, Boolean(draft.job), state.sketchOptionsOpen, state.sketchCastOpen])
    if (!force && key === state.sketchShown) return
    // Do not pull an item out from under the user while they are editing it.
    if (view.sketch.contains(document.activeElement) && document.activeElement.matches('textarea, input')) return
    state.sketchShown = key
    const ready = brief.readiness
    const items = brief.items.map(item => sketchItem(item))
    const title = el('input', { class: 'sketch-title', value: brief.title, placeholder: t`卡的暂定名`, 'aria-label': t`卡的暂定名`, onchange: () => saveBrief({ title: title.value }) })
    // On a phone the sketch folds to its title row; a tap opens it.
    const head = el('div', {
      class: 'sketch-head',
      role: 'button',
      tabindex: '0',
      'aria-expanded': String(state.sketchOpen === true),
      onclick: () => {
        state.sketchOpen = !state.sketchOpen
        view.sketch.classList.toggle('open', state.sketchOpen)
        head.setAttribute('aria-expanded', String(state.sketchOpen))
      },
    }, [el('span', { class: 'sketch-label', text: t`设定草图` }), el('span', { class: 'sketch-pct', text: t`成形 ${ready}%` })])
    view.sketch.classList.toggle('open', state.sketchOpen === true)
    view.sketch.replaceChildren(
      ...[
        head,
        el('div', { class: 'sketch-bar' }, [el('i', { style: `width: ${ready}%` })]),
        el('p', { class: 'sketch-hint', text: ready >= 75 ? t`关键的几件事都清楚了：可以出方案，也可以接着细化。` : t`点任何一项可以直接改；锁上的项向导不会再动。` }),
        title,
        sketchOptions(draft),
        items.length ? el('ul', { class: 'sketch-items' }, items) : el('p', { class: 'sketch-empty', text: t`聊一轮之后，这里会出现舞台、角色、关系这些设定。` }),
        brief.open.length ? el('div', { class: 'sketch-open' }, [el('span', { class: 'sketch-label', text: t`还没定` }), ...brief.open.map(text => el('span', { class: 'chip quiet', text }))]) : null,
      ].filter(Boolean),
    )
  }

  /** The picks about the card and how many openings: the next round and the plan go by them. */
  function sketchOptions(draft) {
    const busy = Boolean(draft.job)
    const options = { ...NO_OPTIONS, ...draft.options }
    const picks = el('details', { class: 'sketch-picks', open: state.sketchOptionsOpen === true, ontoggle: event => (state.sketchOptionsOpen = event.target.open) }, [
      el('summary', {}, [el('span', { class: 'sketch-label', text: t`故事设定` }), el('span', { class: 'hint', text: optionsSummary(options) })]),
      optionsPanel(options, next => saveOptions({ options: next }), { compact: true, disabled: busy, hasPlayerActor: Boolean(draft.playerActorId) }),
    ])
    const cast = el('details', { class: 'sketch-picks', open: state.sketchCastOpen === true, ontoggle: event => (state.sketchCastOpen = event.target.open) }, [
      el('summary', {}, [el('span', { class: 'sketch-label', text: t`登场人物` }), el('span', { class: 'hint', text: castSummary(draft.playerActorId, draft.actorIds) })]),
      castPanel(draft.playerActorId, draft.actorIds, ({ playerActorId, actorIds }) => saveOptions({ playerActorId, actorIds }), { disabled: busy }),
    ])
    const books = el('details', { class: 'sketch-picks', open: state.sketchBooksOpen === true, ontoggle: event => (state.sketchBooksOpen = event.target.open) }, [
      el('summary', {}, [el('span', { class: 'sketch-label', text: t`依托世界书` }), el('span', { class: 'hint', text: worldbooksSummary(draft) || t`不选` })]),
      worldbooksPanel(draft, selection => saveOptions(selection), { disabled: busy }),
    ])
    const count = el('select', { disabled: busy, 'aria-label': t`开场白几个` }, [
      el('option', { value: '0', text: t`向导定（一般 2 个）` }),
      ...[1, 2, 3, 4, 5, 6].map(n => el('option', { value: String(n), text: t`${n} 个` })),
    ])
    count.value = String(draft.greetingCount ?? 0)
    count.addEventListener('change', () => saveOptions({ greetingCount: Number(count.value) }))
    return el('div', { class: 'sketch-opts' }, [
      picks,
      cast,
      books,
      el('label', {}, [el('span', { class: 'sketch-label', text: t`开场白` }), count]),
    ])
  }

  // What each status bar look is: the tile's tooltip, and the words under the large view (themeViewer).
  const THEME_NOTES = () => ({
    plain: t`浅色的卡片，清楚省事，什么卡都合适。`,
    editorial: t`近白的纸透一点清水蓝，衬线字配宋体，留白多，背景有淡淡的星图细线，收起展开很柔和。`,
    meadow: t`手绘的粗黑线条和圆胖的字，云和太阳飘在上面，草地上有小花、蜗牛和一只打盹的小麻雀。`,
    sigil: t`黑曜石的底、鎏金细线和绯红魔纹，宋体，标题前的纹章会轻轻呼吸。适合西幻和暗黑的卡。`,
    daybreak: t`像一页晨间手账：书脊上竖排的大字，雾蓝的衬线标题配一行花体字，数值收在磨砂面板里，细线两头各一个小圆点。`,
    aquarelle: t`一页水彩写生本：手绘墨线框，顶上一幅水彩天空，会随故事里的时间换成清晨、白天、黄昏或夜晚，数值条像一笔水彩，角落一枝嫩叶。`,
    cobalt: t`一张单色孔版印刷：再生纸上只用一种钴蓝油墨，标题压在整块蓝底上反白，页和组自动编号，数值条的末端散成网点，卡里的图印成蓝白双色。`,
    afterschool: t`老招牌底下打开的一台千禧年游戏机菜单：搪瓷招牌、条纹雨棚和录像带计数做标题，下面整块是深蓝的菜单底，每组一个白边蓝窗，黄色名牌，像素格的数值条，心里话是视觉小说的对话框，数值卡像存档格，底下一条按键提示。`,
    lineart: t`一整张工程图纸：带图框、分区号和标题栏的暖灰方格纸，细线画着一台拆开的机器人，鼠标移过时它的头和手臂会沿轴线滑开，红色十字线跟着读出坐标；数值条是带箭头的尺寸线，分组是带字母的引出圈，页签是图纸标签。`,
    signal: t`一块深夜的追踪屏：近黑的底上只有一种薄荷绿，标题后面是一片会聚成云的小格子，几格亮着、错开闪动，细线从各个方块汇到「收起」旁的目标点，分组按扇区编号，数值条是一排格子加一道亮光标；鼠标移上去，附近的小格会亮起来，一个准星跟着走并报出坐标。`,
    mercury: t`整条状态栏铺在一片会流动的液态金属上：镀铬的波纹缓缓起伏，鼠标划过会压出一道涟漪；记录浮在一块块烟色玻璃上，标题和数字是抛光的金属字，数值条是一管带高光的水银，只有银色。`,
    redink: t`黑、白和一种红：粗颗粒的白纸上压着一排黑色块，标题用毛笔字反白写在上面，一轮红日和一道红色飞白横扫而过；左边一根黑柱贯到底，分组一白一黑交替，背后压着巨大的红色编号，数值条是一笔带枯笔的墨。`,
    kaleido: t`黑底上所有颜色撞在一起：标题区一道带颗粒的全色喷流，底边再涌起一道；每个分组是一块镶着自己颜色的黑玻璃，组名压在斜切的色块上，数值条是粗粗的渐变色；鼠标移过会带起一团棱镜光，边框的虹彩跟着转。`,
    auto: t`向导按这张卡的气氛挑三种颜色，方案页还能改。`,
  })

  /**
   * A status bar look as it will be: made-up rows drawn in it, in the 版式 it goes with. 按卡配色 shows one set of
   * colors; the guide picks the card's own. `full` draws more rows, for the large view.
   */
  function themeBar(key, { full = false, seen } = {}) {
    const fields = [
      { path: `${t`艾琳`}.${t`好感`}`, label: t`好感`, show: 'meter', min: 0, max: 100 },
      full ? { path: `${t`艾琳`}.${t`体力`}`, label: t`体力`, show: 'meter', min: 0, max: 100 } : null,
      { path: `${t`艾琳`}.${t`心情`}`, label: t`心情`, show: 'badge' },
      { path: `${t`艾琳`}.${t`内心`}`, label: t`内心`, show: 'text' },
      full ? { path: `${t`艾琳`}.${t`特征`}`, label: t`特征`, show: 'tags' } : null,
      full ? { path: `${t`世界`}.${t`时间`}`, label: t`时间`, show: 'text' } : null,
      { path: `${t`世界`}.${t`地点`}`, label: t`地点`, show: 'text' },
      full ? { path: `${t`你`}.${t`金币`}`, label: t`金币`, show: 'number' } : null,
    ].filter(Boolean)
    const spec = cleanStatusSpec({
      title: t`雾港手记`,
      ...(key === 'auto' ? { palette: { bg: '#f4efe8', ink: '#2b2230', accent: '#9b3d5a' } } : key === 'plain' ? {} : { theme: key }),
      layout: layoutFor('auto'),
      fields,
    })
    const state = {
      [t`艾琳`]: { [t`好感`]: 62, [t`体力`]: 38, [t`心情`]: t`有点不安`, [t`内心`]: t`他像是早就知道会发生什么。`, [t`特征`]: [t`左撇子`, t`怕雷声`] },
      [t`世界`]: { [t`时间`]: t`黄昏`, [t`地点`]: t`旧灯塔下` },
      [t`你`]: { [t`金币`]: 248 },
    }
    return spec ? statusBar(el, spec, state, { collapsible: full, remembers: false, seen, live: full }) : null
  }

  // The small bars of the list. Laid out all at once the first time, fourteen looks (each with its own fonts and
  // pictures) held the page still for about half a second. So a tile shows its frame and name at once and its bar
  // comes when the frame is near the screen, one or two a frame; one drawn before is kept and put back as it is,
  // so picking a look (which draws the list anew) does not draw them again. Small, they are not drawn live (流银's
  // moving metal is the theme's still picture here; the large view has it).
  const tileBars = new Map()
  const tileQueue = []
  let tileFrame = 0
  const fillTile = frame => {
    const key = frame.dataset.theme
    let small = tileBars.get(key)
    if (!small) {
      const bar = themeBar(key, { seen: `tile-${key}` })
      if (!bar) return
      small = el('span', { class: 'forge-theme-scale fresh', inert: true, onanimationend: () => small.classList.remove('fresh') }, [bar])
      tileBars.set(key, small)
    }
    frame.replaceChildren(small)
  }
  const drainTiles = () => {
    tileFrame = 0
    const start = performance.now()
    while (tileQueue.length && performance.now() - start < 12) {
      const frame = tileQueue.shift()
      if (!frame.isConnected || frame.firstChild) continue
      fillTile(frame)
      // Laid out here, so the time it takes is counted against this frame's share.
      void frame.offsetHeight
    }
    if (tileQueue.length) tileFrame = requestAnimationFrame(drainTiles)
    else if (tileWaiting.size) laterTiles()
  }
  // Those further down come too once the ones in view are drawn, one at a time when the page has nothing else to do,
  // so scrolling finds them ready.
  const tileWaiting = new Set()
  let tileIdle = 0
  const laterTiles = () => {
    if (tileIdle) return
    const go = () => {
      tileIdle = 0
      for (const frame of tileWaiting) {
        tileWaiting.delete(frame)
        tileWatch?.unobserve(frame)
        if (frame.isConnected && !frame.firstChild) return queueTile(frame)
      }
    }
    tileIdle = globalThis.requestIdleCallback ? requestIdleCallback(go, { timeout: 1500 }) : setTimeout(go, 300)
  }
  const queueTile = frame => {
    tileQueue.push(frame)
    if (!tileFrame) tileFrame = requestAnimationFrame(drainTiles)
  }
  const tileWatch = globalThis.IntersectionObserver ? new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue
      tileWatch.unobserve(entry.target)
      tileWaiting.delete(entry.target)
      queueTile(entry.target)
    }
  }, { rootMargin: '300px 0px' }) : null

  /** A look in the list: its bar made small (now if it was drawn before, otherwise soon), and its name. */
  function themeTile(key, label) {
    const frame = el('span', { class: 'forge-theme-frame', 'aria-hidden': 'true', 'data-theme': key })
    if (tileBars.has(key)) fillTile(frame)
    else if (tileWatch) {
      tileWatch.observe(frame)
      tileWaiting.add(frame)
    }
    else queueTile(frame)
    return [frame, el('b', { text: label })]
  }

  /**
   * One look at full size over the page, with what it is; the arrows (and ← →) go through the others. `pick(key)`
   * takes the one shown and closes the view; with `disabled` it only shows.
   */
  function themeViewer(values, startKey, { isOn, pick, disabled }) {
    let at = Math.max(0, values.findIndex(([key]) => key === startKey))
    const stage = el('div', { class: 'forge-theme-stage' })
    const name = el('h2')
    const count = el('span', { class: 'forge-theme-count' })
    const note = el('p', { class: 'forge-theme-note' })
    const use = el('button', { type: 'button', class: 'btn primary' })
    // The whole bar in view at once, as large as the room allows: one taller than the room is made smaller (not below
    // about half; past that it scrolls), a short one larger (up to the room's width), and what is left over is split
    // above and below. Its own size changes (folded, fonts in, a picture loaded) fit it again.
    const fit = () => {
      const inner = stage.querySelector('.forge-theme-stage-in')
      if (!inner) return
      const style = getComputedStyle(stage)
      const room = stage.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
      const roomWidth = stage.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      const { offsetWidth: width, offsetHeight: height } = inner
      if (!width || !height || room <= 0) return
      const scale = Math.max(0.45, Math.min(room / height, roomWidth / width, 1.3))
      const shown = height * scale
      inner.style.transform = Math.abs(scale - 1) > 0.005 ? `scale(${scale.toFixed(4)})` : ''
      inner.style.marginTop = shown < room - 1 ? `${((room - shown) / 2).toFixed(1)}px` : ''
      inner.style.marginBottom = `${(shown - height).toFixed(1)}px`
    }
    const sizes = globalThis.ResizeObserver ? new ResizeObserver(fit) : null
    const close = () => { sizes?.disconnect(); dialog.close(); dialog.remove() }
    const show = index => {
      at = (index + values.length) % values.length
      const [key, label] = values[at]
      name.textContent = label
      count.textContent = `${at + 1} / ${values.length}`
      note.textContent = THEME_NOTES()[key] ?? ''
      const bar = themeBar(key, { full: true, seen: `view-${key}` })
      stage.replaceChildren(bar ? el('div', { class: 'forge-theme-stage-in' }, [bar]) : el('p', { class: 'hint', text: t`这个样式画不出来。` }))
      stage.scrollTop = 0
      const inner = stage.querySelector('.forge-theme-stage-in')
      if (inner) sizes?.observe(inner)
      fit()
      const now = isOn(key)
      use.textContent = now ? t`正在用` : t`用这个样式`
      use.disabled = disabled || now
    }
    use.addEventListener('click', () => {
      const [key] = values[at]
      close()
      pick(key)
    })
    const step = by => el('button', { type: 'button', class: 'btn ghost', text: by < 0 ? t`上一个` : t`下一个`, onclick: () => show(at + by) })
    const dialog = el('dialog', { class: 'dialog forge-theme-view', 'aria-label': t`状态栏样式` }, [
      el('div', { class: 'forge-theme-view-head' }, [
        el('div', { class: 'forge-theme-view-title' }, [name, count]),
        el('button', { type: 'button', class: 'btn ghost icon', title: t`关闭`, 'aria-label': t`关闭`, html: ICON_CLOSE, onclick: close }),
      ]),
      stage,
      note,
      el('div', { class: 'row forge-theme-view-actions' }, [step(-1), step(1), el('span', { class: 'grow' }), use]),
    ])
    dialog.addEventListener('cancel', event => { event.preventDefault(); close() })
    dialog.addEventListener('click', event => { if (event.target === dialog) close() })
    dialog.addEventListener('keydown', event => {
      if (event.key === 'ArrowLeft') { event.preventDefault(); show(at - 1) }
      if (event.key === 'ArrowRight') { event.preventDefault(); show(at + 1) }
    })
    show(at)
    document.body.append(dialog)
    dialog.showModal()
    sizes?.observe(stage)
    fit()
    use.disabled ? dialog.querySelector('.forge-theme-view-actions .btn')?.focus() : use.focus()
  }

  /**
   * The picks as rows of buttons, one row per group (OPTION_GROUPS); `onChange(next)` gets
   * them all with the one changed. The status bar's look shows only with the styled bar.
   */
  function optionsPanel(options, onChange, { compact = false, disabled = false, hasPlayerActor = false } = {}) {
    const coc7 = options.ruleSystem === COC7
    const choices = (group, cards = false, tiles = false) => {
      const value = options[group.key] ?? group.defaultValue
      const on = key => (group.kind === 'many' ? value.includes(key) : value === key)
      const pick = key => {
        if (group === RULE_SYSTEM_PICK && on(key)) return
        const next = group.kind === 'many' ? (on(key) ? value.filter(v => v !== key) : [...value, key]) : key
        onChange(settlePicks({ ...options, [group.key]: next }, options, { hasPlayerActor }))
      }
      const values = coc7 && group.coc7Hidden ? group.values.filter(([key]) => !group.coc7Hidden.includes(key)) : group.values
      const buttons = values.map(([key, label]) => {
        const lockedByPc = hasPlayerActor && ((group.key === 'userGender') || (group.key === 'bricks' && key === 'creation'))
        const button = el('button', {
          type: 'button',
          class: cards ? 'forge-brick' : tiles ? 'forge-theme' : null,
          text: cards || tiles ? null : label,
          disabled: disabled || lockedByPc,
          title: lockedByPc ? t`已带入独立主角卡，由主角卡设定接管` : tiles ? THEME_NOTES()[key] ?? null : null,
          'aria-pressed': String(!lockedByPc && on(key)),
          onclick: () => pick(key),
        }, cards ? [el('b', { text: label }), el('span', { text: lockedByPc ? t`已选定独立主角卡，跳过开局捏人问卷。` : group.about[key] })] : tiles ? themeTile(key, label) : [])
        if (!tiles) return button
        // Each seen large (and the others from there), so the list itself can stay small.
        return el('div', { class: 'forge-theme-cell' }, [button, el('button', {
          type: 'button', class: 'forge-theme-zoom', title: t`看大图`, 'aria-label': t`看「${label}」的大图`, html: ICON_ZOOM,
          onclick: () => themeViewer(group.values, key, { isOn: on, pick, disabled }),
        })])
      })
      return el('div', { class: `${cards ? 'forge-bricks' : tiles ? 'forge-themes' : 'seg'}${group.kind === 'many' ? ' many' : ''}`, role: 'group', 'aria-label': group.label }, buttons)
    }
    const row = group => {
      // Bricks say what they do where there is room: each is a choice that costs something. Themes show themselves.
      const cards = group.about && !compact
      const tiles = group.tiles && !compact
      const play = group.key === 'play'
      let hint = group.hint
      if (hasPlayerActor && group.key === 'userGender') hint = t`已带入独立主角卡，身份、性别与称呼将优先按你的主角卡执行。`
      if (coc7 && play) hint = t`开始创作后可以设定调查员的属性和技能。D100 检定由程序结算。`
      if (coc7 && group.key === 'format') hint = t`格式只影响这张卡的剧情变量。选择纯文本卡也会记录调查员数值。`
      return el('div', { class: `forge-pick${cards || tiles ? ' wide' : ''}` }, [
        el('span', { class: 'forge-pick-label', text: group.label }),
        play ? el('div', { class: 'forge-play-options' }, [
          el('div', { class: 'forge-play-rules' }, [
            el('span', { class: 'forge-pick-label', text: RULE_SYSTEM_PICK.label }),
            choices(RULE_SYSTEM_PICK),
          ]),
          choices(group),
        ]) : choices(group, cards, tiles),
        !compact && hint ? el('p', { class: 'hint forge-pick-hint', text: hint }) : null,
      ])
    }
    const shown = OPTION_GROUPS.filter(group => !group.when || group.when(options))
    const advanced = shown.filter(group => group.advanced)
    // What is picked in there stays in view; otherwise it opens only when asked.
    const open = state.advancedOpen ?? (options.bricks.length > 0 || Boolean(options.scale) || options.statusPages || options.plot)
    return el('div', { class: `forge-picks${compact ? ' compact' : ''}` }, [
      ...shown.filter(group => !group.advanced).map(row),
      el('details', { class: 'forge-advanced', open, ontoggle: event => (state.advancedOpen = event.target.open) }, [
        el('summary', { text: t`进阶剧作与制卡积木` }),
        compact ? null : el('p', { class: 'hint', text: t`一般玩故事可全部跳过；想加入日程表、关系网、多结局或复杂规则时再展开。` }),
        ...advanced.map(row),
        options.formatBefore !== undefined ? el('p', { class: 'hint forge-pick-note', text: t`这块积木要记数值，格式改成了「数值 + 美化状态栏」。取消它就改回来。` }) : null,
      ]),
    ])
  }

  const saveOptions = guard(async patch => apply(await api(`/api/forge/${state.draft.id}`, { method: 'PUT', body: patch })))

  function investigatorPanel(draft) {
    if (draft.options.ruleSystem !== COC7) return null
    const setup = draft.coc7Start
    return el('section', { class: 'forge-investigator', 'aria-label': t`玩家调查员` }, [
      el('div', {}, [
        el('b', { text: t`玩家调查员` }),
        setup ? el('span', { class: 'forge-investigator-name', text: setup.name }) : null,
        el('p', { class: 'hint', text: setup
          ? draft.card?.savedCardId && !draft.card.changedSinceSave
            ? t`新开局会带入这张表。`
            : t`已存入草稿，保存角色卡时会一起保存。`
          : t`设置主角的职业、属性和技能。开局时也可以再调整。` }),
      ]),
      el('button', { type: 'button', class: 'btn small', text: setup ? t`编辑调查员` : t`创建调查员`, onclick: () => prepareInvestigator(draft) }),
    ])
  }

  function combatPanel(draft) {
    if (draft.plan?.ruleSystem !== COC7) return null
    const count = draft.plan.coc7Combat?.roster.length ?? 0
    return el('section', { class: 'forge-investigator', 'aria-label': t`参战角色` }, [
      el('div', {}, [
        el('b', { text: t`参战角色` }),
        el('p', { class: 'hint', text: count ? t`已准备 ${count} 名参战角色` : t`给会参战的队友和敌人准备数值。` }),
      ]),
      el('button', { type: 'button', class: 'btn small', text: t`管理参战角色`, onclick: guard(async () => {
        const { openCoCRoster } = await import('/coc7-roster.js')
        openCoCRoster({
          el, initial: draft.plan.coc7Combat,
          suggest: source => api(`/api/forge/${draft.id}/coc7/suggest`, { method: 'POST', body: { source } }),
          async save(coc7Combat) {
            const next = await api(`/api/forge/${draft.id}`, { method: 'PUT', body: { coc7Combat } })
            if (state.draft?.id === draft.id) apply(next)
          },
        })
      }) }),
    ])
  }

  const prepareInvestigator = guard(async draft => {
    const { chooseInvestigator } = await import('/coc7.js')
    if (document.querySelector('.coc7-setup[open]')) return
    await chooseInvestigator(el, draft.title, {
      prepare: true,
      initial: draft.coc7Start,
      defaultName: draft.plan?.user_role.name || state.settingsName,
      async confirm(coc7Start) {
        const next = await api(`/api/forge/${draft.id}`, { method: 'PUT', body: { coc7Start } })
        if (state.draft?.id === draft.id) apply(next)
      },
    })
  })

  function sketchItem(item) {
    const value = el('div', { class: 'sketch-value', tabindex: '0', role: 'button', title: t`点一下修改`, text: item.value || t`（空）` })
    const edit = () => {
      const box = el('textarea', { class: 'sketch-edit', rows: 3 })
      box.value = item.value
      const done = save => {
        if (save && box.value.trim() !== item.value) changeItem(item, { value: box.value.trim(), by: 'user' })
        else renderSketch(true)
      }
      box.addEventListener('blur', () => done(true))
      box.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          event.preventDefault()
          box.blur()
        }
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) box.blur()
      })
      value.replaceWith(box)
      box.focus()
    }
    value.addEventListener('click', edit)
    value.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault()
        edit()
      }
    })
    const lock = el('button', {
      type: 'button',
      class: `sketch-lock${item.locked ? ' on' : ''}`,
      title: item.locked ? t`已锁定：向导不会再改它。点一下解锁` : t`锁定：向导之后不会再改它`,
      'aria-label': item.locked ? t`解锁` : t`锁定`,
      'aria-pressed': String(item.locked),
      html: item.locked ? ICON_LOCK : ICON_OPEN,
      onclick: () => changeItem(item, { locked: !item.locked, by: item.locked ? item.by : 'user' }),
    })
    return el('li', { class: item.locked ? 'locked' : '' }, [
      el('div', { class: 'sketch-row' }, [el('span', { class: 'sketch-key', text: item.label }), el('span', { class: `sketch-by ${item.by}`, text: item.by === 'user' ? t`你定的` : t`向导补的` }), lock]),
      value,
    ])
  }

  /** One item changed, found by its key in the sketch as it is now (a reply coming in may have reordered it). */
  const changeItem = guard(async (item, patch) => {
    const now = state.draft.brief.items
    const items = now.some(i => i.key === item.key) ? now.map(i => (i.key === item.key ? { ...i, ...patch } : i)) : [...now, { ...item, ...patch }]
    await saveBrief({ items })
  })

  const saveBrief = guard(async patch => {
    const brief = { title: state.draft.brief.title, items: state.draft.brief.items, ...patch }
    apply(await api(`/api/forge/${state.draft.id}`, { method: 'PUT', body: { brief } }))
  })

  // ─── 定方案 ───────────────────────────────────────────────────────────
  function planView(draft) {
    const plan = draft.plan
    const core = plan.characters.filter(c => c.kind === 'core')
    const npcs = plan.characters.filter(c => c.kind === 'npc')
    const fields = pairs => el('dl', { class: 'plan-fields' }, pairs.filter(([, v]) => v && (!Array.isArray(v) || v.length)).flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: Array.isArray(v) ? v.join(t`；`) : v })]))
    const bullets = (items, cls = '') => el('ul', { class: `plan-list ${cls}` }, items.map(text => el('li', { text })))
    // 直接改: the plan's people, places, factions and events added, changed and removed here, without a plan written again
    // (server/forge/prompts.mjs editPlanList). One form is open at a time: state.listEdit = { list, name ('' = a new one) }.
    const busy = Boolean(draft.job)
    const written = Boolean(draft.card)
    const putList = guard(async body => {
      state.listEdit = null
      apply(await api(`/api/forge/${draft.id}`, { method: 'PUT', body: { planList: body } }))
    })
    const LISTS = {
      places: { add: t`＋ 加地点`, name: t`地点的名字`, fields: [['description', t`是什么样的地方`, true]] },
      factions: { add: t`＋ 加势力`, name: t`势力的名字`, fields: [['description', t`是什么样的势力`, true]] },
      characters: { add: t`＋ 加配角`, name: t`配角的名字`, fields: [['identity', t`身份，比如：便利店店长`], ['gender', t`性别`], ['relationship', t`和你的关系`]] },
      events: { add: t`＋ 加事件`, name: t`事件的名字`, fields: [['when', t`什么时候发生`], ['keywords', t`对话里提到哪些词时交给模型，用顿号隔开`], ['content', t`发生什么`, true]] },
    }
    const editing = (list, name) => state.listEdit?.list === list && state.listEdit.name === name
    /** 改 and 删 beside an item. */
    const listTools = (list, item) => el('span', { class: 'plan-tools' }, [
      el('button', { type: 'button', class: 'btn ghost small', disabled: busy, text: t`改`, title: t`直接改这一项，不用模型`, onclick: () => { state.listEdit = { list, name: item.name }; render() } }),
      el('button', { type: 'button', class: 'btn ghost small', disabled: busy, text: t`删`, title: t`从方案里去掉`, onclick: () => {
        if (confirm(written ? t`从方案里去掉「${item.name}」？已经为它写好的条目也会去掉。` : t`从方案里去掉「${item.name}」？`)) putList({ list, remove: item.name })
      } }),
    ])
    /** The form for a new item, or over one being changed (its name stays: other things go by it). */
    const listForm = (list, item = null) => {
      const words = LISTS[list]
      const name = el('input', { type: 'text', maxlength: 24, placeholder: words.name, 'aria-label': words.name, disabled: Boolean(item) })
      name.value = item?.name ?? ''
      const boxes = words.fields.map(([key, label, long]) => {
        const box = el(long ? 'textarea' : 'input', { ...(long ? { rows: 2 } : { type: 'text' }), placeholder: label, 'aria-label': label })
        box.value = Array.isArray(item?.[key]) ? item[key].join(t`、`) : item?.[key] ?? ''
        return [key, box]
      })
      const save = () => {
        if (!name.value.trim()) return name.focus()
        const typed = Object.fromEntries(boxes.map(([key, box]) => [key, box.value]))
        putList({ list, ...(item ? { change: { name: item.name, ...typed } } : { add: { name: name.value, ...typed } }) })
      }
      const note = item
        ? written ? t`名字不在这里改。保存后，已经为它写好的条目要重写：回到「动笔」点「接着写」。` : t`名字不在这里改：要换名字，删掉再加，或者用「提意见」。`
        : written ? t`保存后回到「动笔」点「接着写」，只写新加的这一项。` : ''
      return el('div', { class: 'plan-list-form' }, [
        name,
        ...boxes.map(([, box]) => box),
        note ? el('p', { class: 'hint', text: note }) : null,
        el('div', { class: 'row' }, [
          el('button', { type: 'button', class: 'btn ghost small', text: t`取消`, onclick: () => { state.listEdit = null; render() } }),
          el('button', { type: 'button', class: 'btn primary small', disabled: busy, text: t`保存`, onclick: save }),
        ]),
      ])
    }
    /** ＋ 加…, or the form it opens. */
    const listAdd = list => (editing(list, '')
      ? listForm(list)
      : el('button', { type: 'button', class: 'btn ghost small plan-list-add', disabled: busy, text: LISTS[list].add, onclick: () => { state.listEdit = { list, name: '' }; render() } }))
    /** An item's own lines with its tools, or the form over it. */
    const listItem = (list, item, shown) => (editing(list, item.name) ? listForm(list, item) : el('div', { class: 'plan-list-item' }, [shown, listTools(list, item)]))
    const sections = [
      section(t`概要`, [
        el('p', { class: 'plan-name', text: plan.name }),
        plan.summary ? el('p', { class: 'plan-summary', text: plan.summary }) : null,
        plan.ruleSystem === COC7 ? el('span', { class: 'chip quiet', text: t`CoC7 调查` }) : null,
        draft.planModel ? el('p', { class: 'hint', text: t`方案由 ${draft.planModel} 写` }) : null,
      ]),
      plan.warnings.length ? el('div', { class: 'plan-warn' }, [el('b', { text: t`写之前看一眼` }), bullets(plan.warnings)]) : null,
      plan.assumptions.length
        ? section(t`向导补的设定`, [el('p', { class: 'hint', text: t`这些是你没说过、向导替你补上的。不合意的，在下面写一句就会改掉。` }), bullets(plan.assumptions, 'assumed')], 'lamp')
        : null,
      section(t`你的身份`, [investigatorPanel(draft), draft.options.ruleSystem === COC7 ? null : nameField(draft), genderField(draft), fields([[t`身份`, plan.user_role.identity], [t`限制`, plan.user_role.constraints]])]),
      combatPanel(draft),
      section(t`舞台`, [
        fields([[t`类型`, WORLD_KIND.get(plan.world.kind) ?? plan.world.kind], [t`概述`, plan.world.overview]]),
        plan.world.rules.length ? el('h5', { text: t`和常识不同的规则` }) : null,
        plan.world.rules.length ? bullets(plan.world.rules) : null,
        el('h5', { text: t`地点` }),
        ...plan.world.places.map(p => listItem('places', p, fields([[p.name, [p.description, p.scenes.length ? t`场所：${p.scenes.join(t`、`)}` : ''].filter(Boolean).join(' ') || '—']]))),
        listAdd('places'),
        el('h5', { text: t`势力` }),
        ...plan.world.factions.map(f => listItem('factions', f, fields([[f.name, f.description || '—']]))),
        listAdd('factions'),
        plan.world.history.length ? el('h5', { text: t`往事` }) : null,
        plan.world.history.length ? bullets(plan.world.history.map(h => [h.event, h.impact].filter(Boolean).join(t`：`))) : null,
      ]),
      section(t`角色`, [...[...core, ...npcs].map(c => listItem('characters', c, characterCard(c, fields, plan))), listAdd('characters'), newCharsExtractBar(draft)].filter(Boolean)),
      section(t`事件`, [
        el('p', { class: 'hint', text: t`到了时机才交给模型的事：对话里提到关键词，或者数值到了某个程度。` }),
        ...(plan.events ?? []).map((event, index) => listItem('events', event, el('ul', { class: 'plan-list' }, [eventRow(plan, event, index)]))),
        listAdd('events'),
      ]),
      section(t`文风与扮演`, [
        fields([[t`视角`, plan.style.perspective], [t`语言`, plan.style.tone], [t`氛围`, plan.style.mood], [t`参照`, plan.style.reference], [t`特别要求`, plan.style.special]]),
        plan.play_rules.length ? el('h5', { text: t`扮演准则` }) : null,
        plan.play_rules.length ? bullets(plan.play_rules) : null,
      ]),
      plan.game ? section(t`战斗与成长`, gameSection(plan.game, fields)) : null,
      (plan.bricks?.length || draft.options?.bricks?.length || draft.missingBricks?.length) ? section(t`玩法积木`, brickSection(draft, fields, bullets), '', 'bricks') : null,
      lookSummary(draft),
      section(t`开场白`, [
        plan.tracking.enabled ? el('p', { class: 'hint', text: t`每个开场是一个不同的起点。处境和状态栏初始值对不上的开场，带着自己的开局数值，玩家选这个开场时生效。` }) : null,
        el('ol', { class: 'plan-list' }, plan.greetings.map(g => el('li', {}, [
          el('b', { text: g.title }),
          el('span', { text: t` ${[g.start, g.scene, g.situation].filter(Boolean).join(t`：`)}（${g.length} 字）` }),
          greetingState(plan, g),
        ]))),
      ]),
      section(t`世界书`, [
        el('p', { class: 'hint', text: t`常驻的每轮都在；「提到时」的只在对话里出现关键词时才交给模型，省上下文。这些按规则自动配好。` }),
        el('ul', { class: 'plan-entries' }, plan.entries.map(entryRow)),
        worldbookExtractBar(draft),
      ]),
      section(t`头像`, [fields([[t`画谁`, plan.avatar.character], [t`样子`, plan.avatar.description], [t`画风`, plan.avatar.style ? t`${plan.avatar.style}（保存时写进「配图 → 画风」，立绘和背景都按它画）` : '']])]),
    ]
    return el('div', { class: 'forge-plan' }, [
      (draft.job?.kind === 'plan' || draft.job?.kind === 'fill-bricks') ? busyBlock(draft) : draft.error ? errorBlock(draft.error) : null,
      missingBricksBanner(draft),
      el('p', { class: 'forge-lead', text: t`方案出来了。哪里想由 AI 改写，就在那一块点「提意见」并点下面的「让 AI 修改」；下方的开局问卷和随机事件也支持直接编辑保存，不消耗模型用量。` }),
      sourceRow(draft),
      draft.planOptions.length > 1 ? planOptions(draft) : null,
      ...sections,
    ])
  }

  /**
   * 出三版来挑: the versions side by side. One written as a plan can be looked at (the one picked is the plan shown
   * below); one that is still an outline is written when asked for.
   */
  function planOptions(draft) {
    const busy = Boolean(draft.job)
    const written = draft.planOptions.filter(option => option.written).length
    const total = draft.planOptions.length
    return el('section', { class: 'plan-card plan-options' }, [
      el('header', {}, [el('h4', { text: written ? t`${total} 版方案` : t`${total} 版提纲` })]),
      el('p', { class: 'hint', text: written
        ? t`同一段讨论写出的几版。写成方案的可以直接切换，下面显示选中那版的全文；提意见修改、开始写，都用选中的这一版。还只有提纲的，点「写这一版」再写（要再花一次出方案的用量）。`
        : t`同一段讨论写出的几版提纲。挑一版写成完整方案；写完还想看别的版，可以回来再写。` }),
      el('div', { class: 'plan-option-list' }, draft.planOptions.map((option, i) => el('div', { class: `plan-option${option.picked ? ' on' : ''}` }, [
        el('span', { class: 'tag', text: PLAN_ANGLE[option.angle] ?? option.angle }),
        el('b', { text: option.name }),
        option.summary ? el('span', { class: 'plan-option-text', text: option.summary }) : null,
        option.differs ? el('span', { class: 'plan-option-text', text: t`不一样在：${option.differs}` }) : null,
        option.cast.length ? el('span', { class: 'hint', text: t`主要角色：${option.cast.join(t`、`)}` }) : null,
        option.greetings.length ? el('span', { class: 'hint', text: t`开场：${option.greetings.join(t` / `)}` }) : null,
        option.picked
          ? el('span', { class: 'plan-option-now', text: t`下面是这一版` })
          : el('button', { type: 'button', class: `btn small${option.written ? ' ghost' : ''}`, disabled: option.written ? (busy && !isFillJob(draft.job)) : busy, text: option.written ? t`看这一版` : t`写这一版`, onclick: () => (option.written ? pickPlan(i) : writeOption(i)) }),
      ]))),
    ])
  }

  const pickPlan = guard(async index => apply(await api(`/api/forge/${state.draft.id}`, { method: 'PUT', body: { planPick: index } })))
  const writeOption = guard(async index => apply(await api(`/api/forge/${state.draft.id}/plan`, { method: 'POST', body: { option: index } })))

  /** An opening's own starting values, by their status bar names; nothing when it starts from the defaults. */
  function greetingState(plan, greeting) {
    const own = Object.entries(greeting?.state ?? {})
    if (!plan.tracking.enabled || !own.length) return null
    const label = path => plan.tracking.variables.find(v => v.path === path)?.label || path
    return el('span', { class: 'plan-greet-state' }, [el('span', { class: 'hint', text: t`开局数值` }), ...own.map(([path, value]) => el('span', { class: 'chip quiet', text: `${label(path)} ${value}` }))])
  }

  /**
   * The player's name in this card: empty for the one in settings, or a name of
   * the card's own. Saved as it is changed, without redrawing under the cursor.
   */
  function nameField(draft) {
    const box = el('input', {
      type: 'text', class: 'plan-username', maxlength: 24, disabled: Boolean(draft.job), 'aria-label': t`你在这张卡里的名字`,
      placeholder: state.settingsName ? t`用设置里的名字（${state.settingsName}）` : t`用设置里的名字（还没填，叫「你」）`,
    })
    box.value = draft.plan.user_role.name ?? ''
    box.addEventListener('change', guard(async () => {
      const view = await api(`/api/forge/${draft.id}`, { method: 'PUT', body: { userName: box.value.trim() } })
      box.value = view.plan.user_role.name ?? ''
      state.draft = view
      state.shown = mainKey(view)
    }))
    return el('dl', { class: 'plan-fields' }, [
      el('dt', { text: t`名字` }),
      el('dd', {}, [box, el('p', { class: 'hint', text: t`空着就用设置里「你的名字」，以后改了设置也跟着变。填一个名字，用这张卡开的对话里你就叫这个名字。卡里写的都是 {{user}}，导到 SillyTavern 也一样。` })]),
    ])
  }

  /** The player's gender in this card (卡的设定 你的性别, kept with the plan too): how it calls and refers to them. */
  function genderField(draft) {
    const now = draft.plan.user_role.gender ?? ''
    const group = OPTION_GROUPS.find(g => g.key === 'userGender')
    const buttons = group.values.map(([key, label]) => el('button', {
      type: 'button', text: label, disabled: Boolean(draft.job), 'aria-pressed': String(now === key),
      onclick: guard(async () => key !== now && apply(await api(`/api/forge/${draft.id}`, { method: 'PUT', body: { userGender: key } }))),
    }))
    return el('dl', { class: 'plan-fields' }, [
      el('dt', { text: t`性别` }),
      el('dd', {}, [
        el('div', { class: 'seg', role: 'group', 'aria-label': t`你的性别` }, buttons),
        el('p', { class: 'hint', text: draft.card ? t`角色怎么称呼你、用「他」还是「她」按它写。卡的简介会跟着改；已经写好的条目和开场白不会，要改就重写。` : t`角色怎么称呼你、用「他」还是「她」按它写。不限就不写明。` }),
      ]),
    ])
  }

  // ─── 状态栏与门面 ─────────────────────────────────────────────────────
  /** The status bar and the front on a page of their own: edited by hand, saved as changed, free to skip. */
  function lookView(draft) {
    const written = Boolean(draft.card?.writtenAt)
    return el('div', { class: 'forge-plan forge-look' }, [
      (draft.job?.kind === 'plan' || draft.job?.kind === 'fill-bricks') ? busyBlock(draft) : draft.error ? errorBlock(draft.error) : null,
      missingBricksBanner(draft),
      el('p', { class: 'forge-lead', text: written
        ? t`这张卡看起来的样子：每条回复下面的状态栏，和新对话最先看到的开场页。改了马上存进草稿，不用模型；卡已经保存过的，回到「打磨与头像」点「更新这张卡」才会改到卡上。`
        : t`这张卡看起来的样子：每条回复下面的状态栏，和新对话最先看到的开场页。改了马上存，不用模型。不想现在调，可以直接开始写，写完再回来。` }),
      section(t`状态栏`, statusEditor(draft), '', 'status'),
      section(t`门面`, frontEditor(draft)),
    ])
  }

  /** On the plan: what the status bar and the front are now, and the way to 状态栏与门面. */
  function lookSummary(draft) {
    const plan = draft.plan
    const bar = plan.status ?? {}
    const shown = plan.tracking.enabled ? plan.tracking.variables.filter(v => v.path.trim() && v.show !== 'hidden') : []
    const labels = shown.map(v => v.label || v.path)
    const effects = { rain: t`雨`, snow: t`雪`, petals: t`花瓣`, embers: t`火星`, fireflies: t`萤火`, stars: t`星光`, dust: t`浮尘` }
    const effect = plan.cover?.effect ?? bar.effect
    const extras = [
      plan.tracking.enabled && bar.skin ? t`定制外观` : null,
      plan.tracking.enabled && bar.portrait ? t`立绘` : null,
      plan.tracking.enabled && bar.scene ? t`场景图` : null,
      plan.tracking.enabled && bar.phone ? t`小手机` : null,
      effect && effects[effect] ? t`动效：${effects[effect]}` : null,
    ].filter(Boolean)
    return el('section', { class: 'plan-card look-summary' }, [
      el('header', {}, [el('h4', { text: t`状态栏与门面` })]),
      el('dl', { class: 'plan-fields' }, [
        el('dt', { text: t`状态栏` }),
        el('dd', { text: !plan.tracking.enabled ? t`不记录数值` : labels.length ? t`${labels.length} 项：${labels.slice(0, 6).join(t`、`)}${labels.length > 6 ? t` 等` : ''}` : t`还没有要显示的项` }),
        el('dt', { text: t`开场页` }),
        el('dd', { text: plan.cover ? t`有` : t`没有` }),
        extras.length ? el('dt', { text: t`还有` }) : null,
        extras.length ? el('dd', { text: extras.join(t`、`) }) : null,
      ].filter(Boolean)),
      el('div', { class: 'row' }, [
        el('button', { type: 'button', class: 'btn small', disabled: Boolean(draft.job), text: t`调整状态栏与门面`, onclick: () => setStage('look') }),
        el('span', { class: 'hint', text: t`变量、配色、版式、定制外观、开场页、立绘和动效都在那一步，有成品预览。` }),
      ]),
    ])
  }

  /**
   * The tracked variables, edited in place, with the status bar they make
   * (initial values) beside them. Each change is saved as it is made; the
   * editor stays as it is under the cursor.
   */
  function statusEditor(draft) {
    const tracking = draft.plan.tracking
    const busy = Boolean(draft.job)
    let variables = tracking.variables.map(v => ({ ...v }))
    const look = draft.plan.status ?? {}
    // 按卡配色, or under a look of the card's own (定制外观): the three colors the rest is worked out from, here to be changed by hand.
    // Over a theme (定制外观's 起点), a look without colors of its own wears the theme's: none to change here.
    let palette = look.theme === 'auto' || look.skin ? look.palette ?? (look.skin?.base ? null : { bg: '#f7f8f5', ink: '#1c2427', accent: '#2b5869' }) : null
    const save = guard(async ({ enabled = state.draft.plan.tracking.enabled, redraw = false } = {}) => {
      const body = { tracking: { enabled, title: title.value.trim(), variables: variables.filter(v => v.path.trim()), ...(palette ? { palette } : {}) } }
      const view = await api(`/api/forge/${draft.id}`, { method: 'PUT', body })
      if (redraw) return apply(view)
      state.draft = view
      state.shown = mainKey(view)
    })
    const title = el('input', { type: 'text', class: 'var-title', maxlength: 30, disabled: busy, placeholder: t`状态栏标题（可不填）`, 'aria-label': t`状态栏标题` })
    title.value = tracking.title ?? ''
    // The card's language and its main character: what a first variable, or a set of them, is named by.
    const english = /^(en|english)/i.test(String(draft.plan.language ?? ''))
    const lead = draft.plan.characters.find(c => c.kind === 'core')?.name ?? ''

    if (!tracking.enabled) {
      // A first variable to start from, in the card's language.
      const first = lead || draft.plan.name
      const sample = english
        ? { path: `${first}.affection`, label: 'Affection' }
        : { path: `${first}.${zh`好感度`}`, label: zh`好感` }
      return [
        el('p', { class: 'hint', text: t`不记录会变化的数值。要的话，加上状态栏，记下好感、体力这类数值，显示在每条回复下面。` }),
        el('button', { type: 'button', class: 'btn small', disabled: busy, text: t`加上状态栏`, onclick: () => {
          if (!variables.length) variables = [{ ...sample, type: 'number', initial: '20', range: '0~100', show: 'meter', check: '' }]
          save({ enabled: true, redraw: true })
        } }),
      ]
    }

    const preview = el('div', { class: 'status-preview' })
    const rows = el('div', { class: 'var-rows' })
    const specNow = () => {
      const shown = variables.filter(v => v.path.trim())
      return cleanStatusSpec({ title: title.value.trim(), theme: look.theme, palette, skin: look.skin, portrait: look.portrait, scene: look.scene, effect: look.effect, phone: look.phone, layout: look.layout, map: planMap({ ...draft.plan, tracking: { ...tracking, variables: shown } }), fields: shown.map(v => ({ path: v.path, label: v.label, show: v.show, ...rangeOf(v.range), ...(look.pages && v.page ? { page: v.page } : {}) })) })
    }
    // What 调整状态栏 has for a bar's preview (web/card-check.js), once loaded: 试数值 and 定制外观.
    let tools = null
    const starting = () => initialOf(variables.filter(v => v.path.trim()))
    const drawPreview = () => {
      const spec = specNow()
      const edit = state.skinEdit?.id === draft.id ? state.skinEdit : null
      if (spec && edit) edit.spec = spec
      const tried = tools && edit ? { values: tools.triedState(edit, starting()), note: tools.triedNote(edit) } : { values: starting(), note: t`预览 · 初始值` }
      preview.replaceChildren(spec ? statusBar(el, spec, tried.values, { collapsible: false, note: tried.note, art: edit?.lookArt ?? null }) ?? empty() : empty())
    }
    // 试数值 (the preview with other values) and 定制外观 (a model writes a look for this card's bar), for a plan with a bar to dress.
    const tryout = el('div', {})
    const design = el('div', {})
    if (look.ui !== false && !busy) {
      if (state.skinEdit?.id !== draft.id) state.skinEdit = { id: draft.id }
      const edit = state.skinEdit
      edit.spec = specNow() ?? { fields: [] }
      edit.tryKey = `draft:${draft.id}`
      const wear = guard(async () => apply(await api(`/api/forge/${draft.id}`, { method: 'PUT', body: { look: edit.spec.skin ? { palette: edit.spec.palette, skin: edit.spec.skin } : null, ...(edit.spec.skin && edit.spec.effect && edit.spec.effect !== look.effect ? { front: { effect: edit.spec.effect } } : {}) } })))
      import('/card-check.js').then(loaded => {
        if (!loaded.skinPanel || !loaded.tryoutBar || state.skinEdit !== edit) return
        tools = loaded
        tryout.replaceChildren(tools.tryoutBar(el, edit, { spec: () => edit.spec, state: starting(), key: edit.tryKey, onChange: () => {
          drawPreview()
          edit.look?.draw?.()
        } }))
        // 定制外观的图 are a saved card's: the card this draft was saved as.
        edit.onArt = drawPreview
        design.replaceChildren(tools.skinPanel(el, edit, { api, url: `/api/forge/${draft.id}/skin`, stopUrl: `/api/forge/${draft.id}/skin/stop`, state: starting(), redraw: wear, kept: look.skin?.css ?? '', instant: true, cover: draft.plan.cover ? { name: draft.plan.name, cover: draft.plan.cover } : null, busyWords: t`向导正在写，等它写完再设计外观。`, pictureCard: draft.card?.savedCardId ?? '', pickDraw }))
        drawPreview()
      }).catch(() => {})
    }
    const empty = () => el('p', { class: 'hint', text: t`还没有要显示的项。` })
    const drawRows = () => rows.replaceChildren(...variables.map(variableRow))
    const variableRow = (v, index) => {
      const input = (key, attrs) => {
        const box = el('input', { type: 'text', disabled: busy, ...attrs })
        box.value = v[key] ?? ''
        box.addEventListener('input', () => { v[key] = box.value; drawPreview() })
        box.addEventListener('change', () => save())
        return box
      }
      const range = input('range', { class: 'var-range', placeholder: t`范围 0~100`, 'aria-label': t`范围` })
      range.hidden = v.type !== 'number'
      // 册子: what each row keeps, split as the server splits a list.
      const columns = el('input', { type: 'text', class: 'var-range', disabled: busy, placeholder: t`每行记什么，比如 数量、说明`, 'aria-label': t`每行记什么` })
      columns.value = (v.columns ?? []).join(t`、`)
      columns.hidden = v.type !== 'book'
      columns.addEventListener('input', () => { v.columns = columns.value.split(/[、,，\s]+/).filter(Boolean); drawPreview() }) // i18n-ignore: separators
      columns.addEventListener('change', () => save())
      const page = input('page', { class: 'var-range', maxlength: 8, placeholder: t`第几页的页名`, 'aria-label': t`在状态栏哪一页` })
      page.hidden = !look.pages
      const show = el('select', { class: 'var-show', disabled: busy, 'aria-label': t`显示方式` }, SHOWS.map(([value, label]) => el('option', { value, text: label })))
      show.value = v.show
      // 只读: the story never changes it. How it changes then has nothing to say.
      const check = input('check', { class: 'var-check', placeholder: t`什么事会让它怎么变`, 'aria-label': t`怎么变` })
      const locked = el('input', { type: 'checkbox', disabled: busy })
      locked.checked = v.locked === true
      const lock = el('label', { class: 'var-lock', title: t`只读：故事里不会变的量，比如上限、名号。模型会被告知不要改它，回复里改了也会被改回来。` }, [locked, el('span', { text: t`只读` })])
      const settleLock = () => {
        lock.hidden = v.type === 'book'
        check.disabled = busy || (v.locked === true && v.type !== 'book')
        check.placeholder = check.disabled && !busy ? t`只读，不会变` : t`什么事会让它怎么变`
      }
      settleLock()
      locked.addEventListener('change', () => {
        v.locked = locked.checked
        settleLock()
        save()
      })
      const row = el('div', { class: `var-row${v.show === 'hidden' ? ' quiet' : ''}` }, [
        el('div', { class: 'var-line' }, [
          input('path', { class: 'var-path', placeholder: t`谁的.什么，比如 林小雨.好感度`, 'aria-label': t`变量` }),
          input('label', { class: 'var-label', maxlength: 12, placeholder: t`短名`, 'aria-label': t`状态栏上的名字` }),
          show,
          el('button', { type: 'button', class: 'icon-btn', disabled: busy, title: t`删掉这一项`, 'aria-label': t`删掉这一项`, html: ICON_CLOSE, onclick: () => {
            variables.splice(index, 1)
            drawRows()
            drawPreview()
            save()
          } }),
        ]),
        el('div', { class: 'var-line' }, [
          input('initial', { class: 'var-initial', placeholder: v.type === 'book' ? t`名字|数量|说明，几行用；隔开` : t`初始值`, 'aria-label': t`初始值` }),
          range,
          columns,
          page,
          check,
          lock,
        ]),
      ])
      show.addEventListener('change', () => {
        v.show = show.value
        if (SHOW_TYPE[v.show]) v.type = SHOW_TYPE[v.show]
        if (v.type === 'book' && !v.columns?.length) v.columns = [zh`说明`]
        range.hidden = v.type !== 'number'
        columns.hidden = v.type !== 'book'
        columns.value = (v.columns ?? []).join(t`、`)
        settleLock()
        row.classList.toggle('quiet', v.show === 'hidden')
        drawPreview()
        save()
      })
      return row
    }
    const colorRow = () => el('div', { class: 'var-colors' }, [['bg', t`背景`], ['ink', t`文字`], ['accent', t`强调`]].map(([key, label]) => {
      const box = el('input', { type: 'color', disabled: busy, 'aria-label': label })
      box.value = palette[key]
      box.addEventListener('input', () => { palette = { ...palette, [key]: box.value }; drawPreview() })
      box.addEventListener('change', () => save())
      return el('label', {}, [box, el('span', { text: label })])
    }))
    // 变量模板: a set of variables for a kind of story, added to what is there; each is then changed like any other.
    const templatePick = () => {
      const pick = el('select', { class: 'var-template', disabled: busy, 'aria-label': t`加一套变量模板`, title: t`按题材一次加几项常用的变量，加进来以后可以逐项改、删。已经有的不会重复加。`, onchange: () => {
        const id = pick.value
        pick.value = ''
        if (!id) return
        const have = new Set(variables.map(v => v.path.trim()))
        const added = templateVariables(id, { character: lead, english }).filter(v => !have.has(v.path))
        if (!added.length) return toast(t`这套模板里的变量已经都有了`)
        variables.push(...added)
        drawRows()
        drawPreview()
        save()
        toast(t`加了 ${added.length} 项，可以逐项改`)
      } }, [el('option', { value: '', text: t`＋ 加一套模板…` }), ...VARIABLE_TEMPLATES.map(id => el('option', { value: id, text: TEMPLATE_TEXT[id] ?? id }))])
      return pick
    }
    title.addEventListener('input', drawPreview)
    title.addEventListener('change', () => save())
    drawRows()
    drawPreview()
    return [
      el('p', { class: 'hint', text: t`这些数值显示在每条回复下面的状态栏里，模型每轮按「怎么变」更新它们。直接在这里改，上面的预览跟着变；也可以点「提意见」让向导改。` }),
      el('div', { class: 'status-editor' }, [
        el('div', { class: 'var-editor' }, [
          title,
          palette ? colorRow() : null,
          rows,
          el('div', { class: 'row' }, [
            el('button', { type: 'button', class: 'btn small', disabled: busy, text: t`＋ 加一项`, onclick: () => {
              variables.push({ path: '', label: '', type: 'number', initial: '0', range: '0~100', show: 'meter', check: '' })
              drawRows()
              rows.lastElementChild?.querySelector('.var-path')?.focus()
            } }),
            templatePick(),
            el('button', { type: 'button', class: 'btn ghost small', disabled: busy, text: t`不要状态栏`, onclick: () => save({ enabled: false, redraw: true }) }),
          ]),
        ]),
        preview,
      ]),
      tryout,
      design,
    ]
  }

  /**
   * 门面: the card's 开场页 (web/cover.js) and what its status bar shows of pictures and motion. Each change is saved
   * as it is made (the draft's `front`); the cover is shown as the card will open, without the pictures a saved card
   * has.
   */
  function frontEditor(draft) {
    const busy = Boolean(draft.job)
    const cover = draft.plan.cover ?? null
    const bar = draft.plan.status ?? {}
    const hasBar = draft.plan.tracking.enabled && bar.ui !== false
    const put = guard(async front => apply(await api(`/api/forge/${draft.id}`, { method: 'PUT', body: { front } })))
    // A box the bar's 版式 leaves without effect is greyed out, and a ticked one it changes says how.
    const takes = layoutTakes(hasBar ? bar.layout ?? '' : '')
    const check = (label, on, key, title) => {
      const off = takes.off.includes(key)
      const box = el('input', { type: 'checkbox', disabled: busy || off, onchange: () => put({ [key]: box.checked }) })
      box.checked = on
      return el('label', { class: `front-check${off ? ' off' : ''}`, title: off ? takes[key] : title }, [box, el('span', { text: label })])
    }
    const taken = hasBar ? ['scene', 'phone'].filter(key => bar[key] === true && takes[key]).map(key => takes[key]) : []
    const names = { rain: t`雨`, snow: t`雪`, petals: t`花瓣`, embers: t`火星`, fireflies: t`萤火`, stars: t`星光`, dust: t`浮尘` }
    const effect = el('select', { disabled: busy, 'aria-label': t`动效`, onchange: () => put({ effect: effect.value }) }, [el('option', { value: '', text: t`不要` }), ...EFFECTS.map(kind => el('option', { value: kind, text: names[kind] }))])
    effect.value = (cover?.effect ?? bar.effect) || ''
    const layout = el('select', { disabled: busy, 'aria-label': t`版式`, title: t`状态栏怎么排。卡片式：人放在最前面，页签在底下；侧栏式：数值一直在左边，右边换页；卷轴式：顶上是场景图和题字。跟着主题：纸张、水墨、羊皮卷用卷轴式，霓虹、暗夜、终端、深海用侧栏式，其余用卡片式`, onchange: () => put({ layout: layout.value }) }, [['auto', t`跟着主题`], ['card', t`卡片式`], ['rail', t`侧栏式`], ['scroll', t`卷轴式`], ['', t`简洁（原来的）`]].map(([value, text]) => el('option', { value, text })))
    layout.value = draft.front?.layout ?? (draft.front ? 'auto' : '')
    const tagline = el('input', { type: 'text', maxlength: 60, disabled: busy, 'aria-label': t`卡名下面的一句`, placeholder: t`卡名下面的一句`, onchange: () => put({ tagline: tagline.value.trim() || null }) })
    tagline.value = cover?.tagline ?? ''
    const lines = el('textarea', { rows: 3, disabled: busy, 'aria-label': t`开场页上的几行字`, placeholder: t`再写几行，一行一句，最多 4 行`, onchange: () => {
      const written = lines.value.split('\n').map(line => line.trim()).filter(Boolean)
      put({ lines: written.length ? written : null })
    } })
    lines.value = (cover?.lines ?? []).join('\n')
    // 成品预览: what a new chat with this card opens on, one under another: the cover, the start of the first opening,
    // the status bar as the card starts. Without the pictures a saved card has.
    const preview = el('div', { class: 'front-preview' })
    const written = draft.card?.greetings?.find(greeting => greeting.text)?.text ?? ''
    const start = written.replace(/<[^<>]{0,200}>/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
    const opening = el('div', { class: 'front-opening' }, [
      el('small', { class: 'hint', text: t`开场白` }),
      el('p', { text: start ? (start.length > 220 ? `${start.slice(0, 220)}…` : start) : t`（开场白写好以后显示在这里）` }),
    ])
    const shown = draft.plan.tracking.variables.filter(v => v.path.trim())
    const spec = hasBar ? cleanStatusSpec({ title: draft.plan.tracking.title, theme: bar.theme, palette: bar.palette, skin: bar.skin, portrait: bar.portrait, scene: bar.scene, effect: bar.effect, phone: bar.phone, layout: bar.layout, map: planMap({ ...draft.plan, tracking: { ...draft.plan.tracking, variables: shown } }), fields: shown.map(v => ({ path: v.path, label: v.label, show: v.show, ...rangeOf(v.range), ...(bar.pages && v.page ? { page: v.page } : {}) })) }) : null
    const barNow = spec ? statusBar(el, spec, initialOf(shown), { collapsible: false, remembers: false }) : null
    preview.replaceChildren(opening, ...(barNow ? [barNow] : []))
    if (cover) {
      import('/cover.js').then(({ coverPage }) => {
        const page = coverPage(el, { name: draft.plan.name, by: (draft.plan.tags ?? []).slice(0, 3).join(' · '), cover, palette: bar.palette ?? null, skin: bar.skin ?? null, openings: (cover.openings ?? []).map(() => ''), picked: 0, onPick: async () => {} })
        preview.prepend(page.node)
      }).catch(() => {})
    }
    return [
      el('p', { class: 'hint', text: t`开场页显示在开场白上面：卡名、几行字、可以选的开场。图片用这张卡在应用里已有的：卡的头像、角色名册里的立绘和表情（没有立绘时用人设图）、视觉小说的场景图。保存以后在「配图与朗读 → 角色名册」里画，或者点「做成视觉小说」一次备齐。开场页和图片只在 CicaTavern 里显示。` }),
      el('div', { class: 'front-row' }, [
        check(t`开场页`, Boolean(cover), 'cover', t`新对话的开场白上面先显示一页：卡名、简介和开场的选择`),
        hasBar ? check(t`状态栏上放立绘`, bar.portrait === true, 'portrait', t`状态栏顶上显示主要角色的立绘；状态栏里有「心情」这类变量、又画了表情时，立绘跟着换表情`) : null,
        hasBar ? check(t`状态栏上放场景图`, bar.scene === true, 'scene', t`回复写到一个有场景图的地点时，状态栏顶上显示那张图`) : null,
        hasBar ? check(t`小手机`, bar.phone === true, 'phone', t`列表、表格、长段文字和第一页以后的各页不直接摆在状态栏上，变成一排图标，点开在一个小手机里看（背包、任务、情报这类）`) : null,
        el('label', { class: 'front-check' }, [el('span', { text: t`动效` }), effect]),
        hasBar ? el('label', { class: 'front-check' }, [el('span', { text: t`版式` }), layout]) : null,
      ]),
      taken.length ? el('div', { class: 'front-notes' }, taken.map(text => el('small', { class: 'hint front-note', text }))) : null,
      cover ? el('div', { class: 'front-words' }, [tagline, lines]) : null,
      cover ? el('div', { class: 'front-row' }, [check(t`导出到 SillyTavern 时带上开场页`, cover.st !== false, 'coverSt', t`带上：导出的卡第一条开场白是开场页（要装酒馆助手才显示；没装的人看到一行说明，要左右切换消息选开场）。不带：导出的卡和没有开场页时一样`)]) : null,
      el('p', { class: 'front-whole-head' }, [el('strong', { text: t`成品预览` }), el('small', { class: 'hint', text: t`新对话打开时从上到下的样子：开场页、开场白的开头、状态栏。图片要保存以后才有。` })]),
      preview,
      // The pictures are a written card's: with one, they can be drawn from here, the same as 做成视觉小说 gets ready.
      prepareArt && draft.card?.writtenAt ? pictureRow(draft, busy) : null,
      exportRow(draft, busy),
    ]
  }

  /**
   * 导出这张卡…: the saved card with what is ticked of its pictures, 正则集 and settings, as one zip (web/card-pack.js).
   * Of the card as it was last saved: changes made since go once 更新这张卡 is clicked.
   */
  function exportRow(draft, busy) {
    const savedId = draft.card?.savedCardId
    // The phone app's WebView saves no download itself (as 导出 PNG).
    if (!exportPack || !savedId || (document.documentElement.dataset.edition === 'android' && !saveDownload)) return null
    return el('div', { class: 'front-row' }, [
      el('button', { type: 'button', class: 'btn small', disabled: busy, text: t`导出这张卡…`, title: t`导出成一个压缩包：这张卡，加上你勾选的立绘、表情、场景图、开场页的图、正则集和配图设置`, onclick: () => exportPack({ id: savedId, name: draft.plan?.name || draft.title }) }),
      el('small', { class: 'hint', text: t`连图片和设置一起带走：勾选要带的内容，导出成一个压缩包，别人在 CicaTavern 里导入就都装回卡上。导出的是上次保存的卡，改过以后先到「打磨与头像」点「更新这张卡」。` }),
    ])
  }

  /** 备齐门面图 with what to draw beside it: the 立绘 always, 表情 and 场景 as ticked (kept while the window is open). */
  function pictureRow(draft, busy) {
    const want = (state.pictureWants = state.pictureWants ?? ({ faces: true, scenes: true, forms: true, map: true, creation: true }))
    const cast = draft.plan.characters.filter(c => c.looks_tags).length
    const places = (draft.plan.world?.places ?? []).length
    const { forms, map, options } = extraPictures(draft.plan)
    const tick = (key, label, title) => {
      const box = el('input', { type: 'checkbox', disabled: busy, onchange: () => { want[key] = box.checked } })
      box.checked = want[key]
      return el('label', { class: 'front-check', title }, [box, el('span', { text: label })])
    }
    return el('div', { class: 'front-row' }, [
      el('button', { type: 'button', class: 'btn small', disabled: busy, text: t`备齐门面图…`, title: t`给这张卡画立绘、表情和方案里各个地点的场景图（先保存这张卡）。开始前选画图方式，写明一共几张`, onclick: () => preparePictures(want) }),
      el('span', { class: 'hint', text: t`立绘 ${cast} 张` }),
      tick('faces', t`表情（每人 7 张）`, t`照着立绘给每个角色画七种表情，状态栏和视觉小说里立绘会换表情。画图方式不能照图改时不画`),
      tick('scenes', t`场景 ${places} 张`, t`给方案里的每个地点画一张场景图，状态栏顶上和开场页的背景会用`),
      forms ? tick('forms', t`形态 ${forms} 张`, t`给游戏规则里写了长相的每个形态画一张，状态栏的形态链和游戏菜单里用；不画表情`) : null,
      map ? tick('map', t`地图 1 张`, t`画一张这个世界的地图，作状态栏「地图」的底图；地点的位置画好后在「修改角色卡 → 状态栏」里拖`) : null,
      options.length ? tick('creation', t`建角页 ${options.length} 张`, t`给建角页上写了长相的选项各画一张小图`) : null,
      el('small', { class: 'hint', text: t`用「配图与朗读」里设的画图方式，花的是画图那边的额度。头像在「打磨与头像」里画。` }),
    ])
  }

  /**
   * What 备齐门面图 can draw beyond the cast and the places: the 形态 the rules give a look (they are in the cast once
   * the card is saved), the world's map where the bar has one, the 建角页's options that have a look.
   */
  function extraPictures(plan) {
    const forms = Object.values(plan.game?.forms ?? {}).flat().filter(form => form.looks).length
    const map = plan.tracking?.variables?.some(variable => variable.show === 'map') ? mapPrompt(plan) : ''
    const options = (plan.creation?.fields ?? []).filter(field => field.kind === 'pick').flatMap(field => field.options.filter(option => field.looks?.[option]).map(option => ({ label: field.label, option, prompt: field.looks[option] })))
    return { forms, map, options }
  }

  /** The world's map, to be drawn: its places by name, nothing written on it (the bar puts the names on). */
  function mapPrompt(plan) {
    const places = (plan.world?.places ?? []).map(place => place.name).filter(Boolean).slice(0, 16)
    const style = plan.avatar?.style ? `, ${plan.avatar.style}` : ''
    return `An illustrated top-down map of the world of ${plan.name || 'this story'}, seen from above like an old fantasy map, with distinct regions for: ${places.join(', ')}. No text, no letters, no labels, no people${style}`
  }

  /** How a core character's stages read: names, and the range of the tracked value each covers. */
  function stagesLine(plan, c) {
    if (!c.stages?.length) return ''
    const staged = plan.entries.some(e => e.owner === c.name && e.staged)
    if (!staged) return t`（写了分阶段，但用来分阶段的数值不在状态栏里，这次不分）`
    const label = plan.tracking.variables.find(v => v.path === c.stage_by)?.label || c.stage_by
    const parts = c.stages.map((s, i) => {
      const from = i ? c.stages[i - 1].until : ''
      const range = s.until && from ? `${from}~${s.until}` : s.until ? `< ${s.until}` : `≥ ${from}`
      return t`${s.name}（${label} ${range}）${s.main.length ? t`：${s.main.join(t`、`)}` : ''}`
    })
    return parts.join(' → ')
  }

  /** 战斗与成长 in the plan: how the player starts. The card's 游戏规则 can change it afterwards. */
  function gameSection(game, fields) {
    const { body, grace, mind, charm } = game.attributes
    return [
      el('p', { class: 'hint', text: t`保存后这张卡开着完整规则，开局就能打。想改就告诉向导，或者保存后在角色卡的「游戏规则」里改。` }),
      fields([
        [t`属性`, t`体魄 ${body}、灵巧 ${grace}、心智 ${mind}、魅力 ${charm}`],
        [t`技能`, game.skills.map(skill => (skill.adds?.length ? t`${skill.name}（${addsText(skill.adds, game.energyName)}）` : skill.name))],
        [t`开局物品`, game.things.map(thing => (thing.count > 1 ? `${thing.name} ×${thing.count}` : thing.name))],
        [t`常见敌人`, game.foes.map(foe => foe.name)],
        [t`同伴`, (game.companions ?? []).map(companion => (companion.start ? companion.name : t`${companion.name}（之后入队）`))],
        [t`气力叫作`, game.energyName],
        [game.words?.perk || t`天赋`, (game.perks ?? []).map(perk => (perk.note ? t`${perk.name}：${perk.note}` : perk.name))],
        [t`等级阶梯`, game.ranks?.join(' → ')],
        [t`阶梯跨度`, game.ranks?.length ? (game.rankSpan === 'narrow' ? t`小：差几级才打不过` : t`大：差一级就很难打`) : ''],
        [t`理智`, game.sanity ? t`记录，受到惊吓会掉` : ''],
      ]),
    ]
  }

  const brickRootOf = plan => (plan?.creation?.root || (String(plan?.language ?? '').toLowerCase().startsWith('en') ? 'Protagonist' : '主角')) // i18n-ignore: MVU variable root

  const openBrickEditor = (draft, brick) => {
    const plan = draft.plan
    if (brick === 'creation') {
      state.brickEdit = {
        draftId: draft.id,
        brick: 'creation',
        data: {
          intro: plan.creation?.intro ?? '',
          fields: (plan.creation?.fields ?? []).map(f => ({
            label: f.label ?? '',
            kind: f.kind ?? 'pick',
            optionsText: (f.options ?? []).join(t`、`),
            total: Number(f.total) || 6,
            target: f.target === 'inventory' ? 'inventory' : 'background',
            path: f.path ?? '',
            note: f.note ?? '',
            type: f.type ?? '',
          })),
        },
      }
    } else if (brick === 'events') {
      state.brickEdit = {
        draftId: draft.id,
        brick: 'events',
        data: {
          rate: plan.random_events?.rate || 'normal',
          groups: (plan.random_events?.groups ?? []).map(g => ({
            when: g.when ?? '',
            itemsText: (g.items ?? []).join('\n'),
          })),
        },
      }
    }
  }

  let fallbackPreviewDialog = null
  const previewCreationForm = async draft => {
    const plan = draft?.plan
    if (!plan?.creation?.fields?.length) {
      toast(t`请先添加至少一个开局问卷问题后再试填预览`)
      return
    }
    const dialogNode = document.getElementById('creation-dialog')
      ?? (fallbackPreviewDialog = fallbackPreviewDialog ?? document.body.appendChild(el('dialog', { class: 'dialog cr-modal' })))
    const spec = { ...plan.creation, root: brickRootOf(plan) }
    const result = await openCreationDialog({
      dialog: dialogNode,
      el,
      creation: spec,
      cardName: plan.name || draft.brief?.title || '',
      previewOnly: true,
      variables: plan.tracking?.variables ?? [],
      initialAnswers: state.creationPreview?.draftId === draft.id ? state.creationPreview.answers : null,
    })
    if (!result?.answers) return
    state.creationPreview = { draftId: draft.id, answers: result.answers, previewState: result.previewState }
    toast(t`试填完成：以下仅为开局写入模拟结果，未创建对话。`)
    refreshBricksSection(draft)
  }

  function refreshBricksSection(draft) {
    const sec = view.main.querySelector('[data-forge-section="bricks"]')
    if (sec) {
      const head = sec.firstElementChild
      const note = sec.lastElementChild?.tagName === 'TEXTAREA' ? sec.lastElementChild : null
      const fields = rows => el('dl', { class: 'plan-fields' }, rows.filter(([, value]) => value && (!Array.isArray(value) || value.length)).flatMap(([label, value]) => [
        el('dt', { text: label }),
        el('dd', Array.isArray(value) ? { class: 'chips' } : { text: value }, Array.isArray(value) ? value.map(item => el('span', { class: 'chip', text: item })) : []),
      ]))
      const bullets = items => el('ul', { class: 'plan-list' }, items.map(item => el('li', { text: item })))
      sec.replaceChildren(...[head, ...brickSection(draft, fields, bullets), note].filter(Boolean))
      return
    }
    state.shown = ''
    renderMain()
  }

  function buildCreationEditor(draft) {
    const plan = draft.plan
    const edit = state.brickEdit
    const data = edit.data
    const root = brickRootOf(plan)
    const variables = plan.tracking?.variables ?? []
    const bookDefault = defaultInventoryPath({ root }, variables)
    const rowsBox = el('div', { class: 'brick-editor-rows' })

    const drawRows = () => {
      rowsBox.replaceChildren(...data.fields.map((row, idx) => {
        const isPoints = row.kind === 'points'
        const isPick = row.kind === 'pick'
        const labelInput = el('input', { value: row.label, maxlength: '10', placeholder: t`问题名（如 随身物品 / 出身）`, 'aria-label': t`问题名称` })
        labelInput.oninput = () => { row.label = labelInput.value }

        const kindSelect = el('select', { 'aria-label': t`问题类型` }, [
          el('option', { value: 'pick', text: t`单选选项`, selected: row.kind === 'pick' }),
          el('option', { value: 'text', text: t`自由输入`, selected: row.kind === 'text' }),
          el('option', { value: 'points', text: t`分配点数`, selected: row.kind === 'points' }),
        ])
        kindSelect.onchange = () => {
          row.kind = kindSelect.value
          if (row.kind === 'points') row.target = 'background'
          drawRows()
        }

        const optionsInput = el('input', { value: row.optionsText, placeholder: isPoints ? t`分配项，用逗号或顿号分隔（如 观察、口才）` : t`选项，用逗号或顿号分隔（如 笔记本电脑、录音笔）`, 'aria-label': t`选项列表` })
        optionsInput.oninput = () => { row.optionsText = optionsInput.value }

        const totalInput = el('input', { type: 'number', min: '1', max: '40', value: String(row.total ?? 6), 'aria-label': t`可分配点数` })
        totalInput.oninput = () => { row.total = Number(totalInput.value) || 6 }

        const targetSelect = el('select', { 'aria-label': t`答案写入位置` }, [
          el('option', { value: 'background', text: t`仅作背景（写入变量）`, selected: row.target !== 'inventory' }),
          el('option', { value: 'inventory', text: t`加入开局背包（按「物品 × 1」写入）`, selected: row.target === 'inventory' }),
        ])
        const pathInput = el('input', { value: row.path, placeholder: row.target === 'inventory' ? bookDefault : `${root}.${row.label || t`问题名`}`, 'aria-label': t`变量路径` })
        pathInput.oninput = () => { row.path = pathInput.value }
        const varChips = variables.length
          ? el('div', { class: 'row', style: 'gap:4px;flex-wrap:wrap;margin-top:4px' }, variables.slice(0, 6).map(v => el('button', {
            type: 'button',
            class: 'btn small ghost',
            text: v.label && v.label !== v.path ? `${v.label} (${v.path})` : v.path,
            onclick: () => {
              row.path = v.path
              pathInput.value = v.path
            },
          })))
          : null
        targetSelect.onchange = () => {
          row.target = targetSelect.value
          if (row.target === 'inventory' && (!row.path.trim() || row.path === `${root}.${row.label}`)) {
            row.path = bookDefault
            pathInput.value = bookDefault
          } else if (row.target === 'background' && row.path === bookDefault) {
            row.path = ''
            pathInput.value = ''
          }
          pathInput.placeholder = row.target === 'inventory' ? bookDefault : `${root}.${row.label || t`问题名`}`
        }

        const noteInput = el('input', { value: row.note, maxlength: '60', placeholder: t`说明（可选，显示在问题旁）`, 'aria-label': t`说明` })
        noteInput.oninput = () => { row.note = noteInput.value }

        return el('div', { class: 'brick-editor-item', 'data-creation-field-row': String(idx) }, [
          el('div', { class: 'brick-editor-row' }, [
            labelInput,
            kindSelect,
            el('button', { type: 'button', class: 'btn small ghost danger', text: t`删除`, onclick: () => { data.fields.splice(idx, 1); drawRows() } }),
          ]),
          isPick ? el('label', { class: 'brick-editor-sub' }, [el('span', { text: t`选项（至少 2 个）` }), optionsInput]) : null,
          isPoints ? el('div', { class: 'brick-editor-row' }, [
            el('label', { class: 'brick-editor-sub' }, [el('span', { text: t`总点数` }), totalInput]),
            el('label', { class: 'brick-editor-sub grow' }, [el('span', { text: t`属性项（至少 2 项）` }), optionsInput]),
          ]) : null,
          !isPoints ? el('div', { class: 'brick-editor-row' }, [
            el('label', { class: 'brick-editor-sub' }, [el('span', { text: t`答案去向` }), targetSelect]),
            el('div', { class: 'brick-editor-sub grow' }, [
              el('span', { text: t`写入变量路径` }),
              pathInput,
              varChips,
            ].filter(Boolean)),
          ]) : null,
          el('label', { class: 'brick-editor-sub' }, [el('span', { text: t`说明` }), noteInput]),
        ].filter(Boolean))
      }))
      if (!data.fields.length) {
        rowsBox.replaceChildren(el('p', { class: 'hint', text: t`还没有问题，点下面「添加问题」新建，或留空保存将把此积木标为待补齐。` }))
      }
    }
    drawRows()

    const introInput = el('input', { value: data.intro, maxlength: '120', placeholder: t`开局前对玩家说的一句话` })
    introInput.oninput = () => { data.intro = introInput.value }

    const saveBtn = el('button', {
      type: 'button',
      class: 'btn small primary',
      'data-action': 'save-creation-brick',
      text: t`保存问卷配置`,
      onclick: guard(async () => {
        const splitOpts = raw => String(raw ?? '').split(/[,，、\n]/).map(s => s.trim()).filter(Boolean)
        const fields = []
        for (const r of data.fields) {
          const label = String(r.label ?? '').trim()
          if (!label) throw new Error(t`每个问题都要写上名称`)
          const options = splitOpts(r.optionsText)
          if (r.kind !== 'text' && options.length < 2) throw new Error(t`「${label}」至少要写 2 个选项`)
          const path = cleanPath(String(r.path ?? '').replace(/[{}\s]+/g, ''))
          fields.push({
            label,
            kind: r.kind,
            options: r.kind === 'text' ? [] : options,
            note: String(r.note ?? '').trim(),
            ...(r.kind === 'points' ? { total: Number(r.total) || 6 } : {}),
            ...(r.target === 'inventory' && r.kind !== 'points' ? { target: 'inventory' } : {}),
            ...(path && r.kind !== 'points' ? { path } : {}),
            ...(r.type === 'list' && r.kind !== 'points' ? { type: 'list' } : {}),
          })
        }
        const next = await api(`/api/forge/${draft.id}`, {
          method: 'PUT',
          body: { planCreation: { intro: String(data.intro ?? '').trim(), fields } },
        })
        state.brickEdit = null
        state.creationPreview = null
        apply(next)
        toast(t`已保存开局问卷配置`)
      }),
    })

    return el('div', { class: 'brick-editor-panel', 'data-brick-editor': 'creation' }, [
      el('label', { class: 'brick-editor-sub' }, [el('span', { text: t`卷首引导语` }), introInput]),
      rowsBox,
      el('div', { class: 'brick-editor-actions' }, [
        el('button', {
          type: 'button',
          class: 'btn small ghost',
          'data-action': 'add-creation-field',
          text: t`+ 添加问题`,
          onclick: () => {
            data.fields.push({ label: '', kind: 'pick', optionsText: '', total: 6, target: 'background', path: '', note: '', type: '' })
            drawRows()
          },
        }),
        el('span', { class: 'grow' }),
        el('button', { type: 'button', class: 'btn small ghost', text: t`取消`, onclick: () => { state.brickEdit = null; refreshBricksSection(draft) } }),
        saveBtn,
      ]),
    ])
  }

  function buildEventsEditor(draft) {
    const edit = state.brickEdit
    const data = edit.data
    const groupsBox = el('div', { class: 'brick-editor-rows' })

    const rateSelect = el('select', { 'aria-label': t`触发频率` }, [
      ['rare', t`偶尔（约每 ${EVENT_RATES.rare} 轮一次）`],
      ['normal', t`适中（约每 ${EVENT_RATES.normal} 轮一次）`],
      ['often', t`频繁（约每 ${EVENT_RATES.often} 轮一次）`],
    ].map(([value, text]) => el('option', { value, text, selected: data.rate === value })))
    rateSelect.onchange = () => { data.rate = rateSelect.value }

    const drawGroups = () => {
      groupsBox.replaceChildren(...data.groups.map((group, idx) => {
        const whenInput = el('input', { value: group.when, maxlength: '60', placeholder: t`触发场合（可留空，如：夜巡时 / 雨天在集市）`, 'aria-label': t`触发场合` })
        whenInput.oninput = () => { group.when = whenInput.value }
        const itemsArea = el('textarea', { rows: 3, placeholder: t`每行一条随机事件（每组至少 2 条）`, 'aria-label': t`事件条目` }, group.itemsText)
        itemsArea.oninput = () => { group.itemsText = itemsArea.value }
        return el('div', { class: 'brick-editor-item', 'data-event-group-row': String(idx) }, [
          el('div', { class: 'brick-editor-row' }, [
            whenInput,
            el('button', { type: 'button', class: 'btn small ghost danger', text: t`删除这组`, onclick: () => { data.groups.splice(idx, 1); drawGroups() } }),
          ]),
          itemsArea,
        ])
      }))
      if (!data.groups.length) {
        groupsBox.replaceChildren(el('p', { class: 'hint', text: t`还没有事件组，点「添加事件组」创建，或留空保存将把此积木标为待补齐。` }))
      }
    }
    drawGroups()

    const saveBtn = el('button', {
      type: 'button',
      class: 'btn small primary',
      'data-action': 'save-events-brick',
      text: t`保存随机事件`,
      onclick: guard(async () => {
        const groups = data.groups.map(g => ({
          when: String(g.when ?? '').trim(),
          items: String(g.itemsText ?? '').split(/\n+/).map(s => s.trim()).filter(Boolean),
        })).filter(g => g.items.length > 0 || g.when)
        for (const g of groups) {
          if (g.items.length < 2) throw new Error(t`每组随机事件至少填 2 条，或删掉空组`)
        }
        const next = await api(`/api/forge/${draft.id}`, {
          method: 'PUT',
          body: { planRandomEvents: { rate: data.rate, groups } },
        })
        state.brickEdit = null
        apply(next)
        toast(t`已保存随机事件配置`)
      }),
    })

    return el('div', { class: 'brick-editor-panel', 'data-brick-editor': 'events' }, [
      el('label', { class: 'brick-editor-sub' }, [el('span', { text: t`发生频率` }), rateSelect]),
      groupsBox,
      el('div', { class: 'brick-editor-actions' }, [
        el('button', {
          type: 'button',
          class: 'btn small ghost',
          'data-action': 'add-event-group',
          text: t`+ 添加事件组`,
          onclick: () => {
            data.groups.push({ when: '', itemsText: '' })
            drawGroups()
          },
        }),
        el('span', { class: 'grow' }),
        el('button', { type: 'button', class: 'btn small ghost', text: t`取消`, onclick: () => { state.brickEdit = null; refreshBricksSection(draft) } }),
        saveBtn,
      ]),
    ])
  }

  /** 玩法积木 in the plan: shows every selected brick cleanly, exposes direct form editors + trial fill preview. */
  function brickSection(draft, fields, bullets) {
    const plan = draft.plan
    const books = plan.tracking.variables.filter(v => v.type === 'book')
    const events = plan.random_events
    const judge = plan.judge
    const moves = plan.world_moves
    const schedule = plan.schedule
    const relations = plan.relations
    const routes = plan.routes
    const form = plan.creation
    const cost = draft.brickCost
    const missingSet = new Set(draft.missingBricks ?? [])
    const busy = Boolean(draft.job) || state.saving
    const allowPlanMutation = (!draft.job || isFillJob(draft.job)) && !state.saving
    const activeSet = new Set([...(draft.options?.bricks ?? []), ...(plan.bricks ?? []), ...missingSet])
    const activeBricks = BRICKS.filter(b => activeSet.has(b))
    const root = brickRootOf(plan)

    const summaryFor = brick => {
      if (brick === 'books' && books.length) {
        return bullets(books.map(v => t`${v.label || v.path}：每行记${v.columns.join(t`、`)}`))
      }
      if (brick === 'selfcheck' && plan.selfcheck?.length) return bullets(plan.selfcheck)
      if (brick === 'events' && events?.groups.length) {
        return el('div', {}, [
          el('p', { class: 'hint', text: t`约每 ${EVENT_RATES[events.rate]} 轮触发一次` }),
          ...events.groups.map(group => fields([[group.when || t`名单`, group.items]])),
        ])
      }
      if (brick === 'judge' && judge?.ranks.length) {
        return fields([
          [t`比什么`, judge.measure],
          [t`什么时候判`, judge.when],
          [t`等级`, judge.ranks.join(' < ')],
          [t`差距`, judge.gaps.map(gap => t`差 ${gap.gap}：${gap.result}`)],
          [t`已知`, judge.known.map(item => `${item.name} ${item.rank}`)],
          [t`运气`, judge.dice ? t`平手看骰子` : t`不看运气`],
        ])
      }
      if (brick === 'world' && moves?.lines.length) {
        return el('div', {}, [
          el('p', { class: 'hint', text: t`约每 ${EVENT_RATES[moves.rate]} 轮推动一步` }),
          fields(moves.lines.map(line => [line.name, line.stages.join(' → ')])),
        ])
      }
      if (brick === 'schedule' && schedule?.people.length) {
        return el('div', {}, [
          el('p', { class: 'hint', text: schedule.periods.join(' → ') }),
          fields(schedule.people.map(person => [person.name, [...schedule.periods.map((period, i) => (person.slots[i] ? t`${period}：${person.slots[i]}` : '')).filter(Boolean), person.off ? t`不照日程的时候：${person.off}` : ''].filter(Boolean)])),
        ])
      }
      if (brick === 'relations' && relations?.pairs.length) {
        return fields(relations.pairs.map(pair => [t`${pair.a}和${pair.b}`, pair.knot ? t`${pair.now}。没解开的事：${pair.knot}` : pair.now]))
      }
      if (brick === 'routes' && routes?.routes.length) {
        return fields(routes.routes.map(route => [route.name, [t`走上这条线：${route.enter || t`看故事怎么走`}`, t`节点：${route.marks.join(' → ')}`, t`结局：${route.ending}`]]))
      }
      if (brick === 'creation' && form?.fields.length) {
        return el('div', {}, [
          form.intro ? el('p', { class: 'hint', text: form.intro }) : null,
          fields(form.fields.map(field => {
            const path = creationFieldPath(field, root, plan.tracking?.variables ?? [])
            const where = field.target === 'inventory'
              ? t`加入开局背包（${path} × 1）`
              : field.kind === 'points' ? t`分配点数到 ${root}.*` : t`仅作背景（${path}）`
            const vals = field.kind === 'text' ? t`玩家自己写` : field.kind === 'points' ? t`${field.total} 点分给：${field.options.join(t`、`)}` : field.options.join(t`、`)
            return [field.label, `${vals} · ${where}`]
          })),
        ].filter(Boolean))
      }
      return el('p', { class: 'hint', text: brick === 'creation' || brick === 'events' ? t`目前还没有可写入成品的内容，可点「直接编辑」填写，或点「补齐这项」让 AI 补全。` : t`目前还没有可写入成品的内容，可点「补齐这项」生成或点「提意见」。` })
    }

    const previewSummary = () => {
      if (state.creationPreview?.draftId !== draft.id || !state.creationPreview?.previewState) return null
      return el('div', { class: 'brick-preview-result', 'data-creation-preview-result': '1' }, [
        el('strong', { text: t`最近一次试填写入预览（未创建对话）` }),
        el('pre', { text: JSON.stringify(state.creationPreview.previewState, null, 2) }),
      ])
    }

    return [
      el('p', { class: 'hint', text: t`已选积木都在这里：支持直接编辑的项修改后可直接保存（不花模型用量），标为「待补齐」的项也可以一键定向补齐。` }),
      cost ? el('p', { class: 'hint', text: t`这些规则常驻约 ${cost.always} 字，模型每轮大概多写 ${cost.reply} 字。` }) : null,
      el('div', { class: 'brick-cards' }, activeBricks.map(brick => {
        const isMissing = missingSet.has(brick)
        const isEditing = state.brickEdit?.draftId === draft.id && state.brickEdit.brick === brick
        const editable = brick === 'creation' || brick === 'events'
        return el('div', { class: `brick-card${isMissing ? ' is-missing' : ''}`, 'data-brick': brick }, [
          el('div', { class: 'brick-card-head' }, [
            el('div', { class: 'brick-card-title' }, [
              el('h5', { text: brickLabel(brick) }),
              el('span', { class: `chip ${isMissing ? 'warn' : 'ok'}`, 'data-brick-status': isMissing ? 'missing' : 'ready', text: isMissing ? t`待补齐` : t`已就绪` }),
            ]),
            el('div', { class: 'brick-card-actions' }, [
              isMissing ? el('button', { type: 'button', class: 'btn small', disabled: busy, text: t`补齐这项`, onclick: () => fillMissingBrick(brick) }) : null,
              brick === 'creation' && form?.fields?.length
                ? el('button', { type: 'button', class: 'btn small ghost', 'data-action': 'preview-creation-brick', text: t`预览开局问卷`, onclick: () => previewCreationForm(draft) })
                : null,
              editable
                ? el('button', {
                    type: 'button',
                    class: 'btn small ghost',
                    disabled: !allowPlanMutation,
                    'data-action': `edit-${brick}-brick`,
                    text: isEditing ? t`收起编辑` : t`直接编辑`,
                    onclick: () => {
                      state.brickEdit = isEditing ? null : (openBrickEditor(draft, brick), state.brickEdit)
                      refreshBricksSection(draft)
                    },
                  })
                : null,
            ].filter(Boolean)),
          ]),
          isEditing
            ? (brick === 'creation' ? buildCreationEditor(draft) : buildEventsEditor(draft))
            : summaryFor(brick),
          brick === 'creation' && !isEditing ? previewSummary() : null,
        ].filter(Boolean))
      })),
    ].filter(Boolean)
  }

  /** An event in the plan: when it comes in, and whether it made it into the card (it needs a way to come in). */
  function eventRow(plan, event, index) {
    const label = path => plan.tracking.variables.find(v => v.path === path)?.label || path
    const triggers = [
      event.keywords.length ? t`提到：${event.keywords.join(t`、`)}` : '',
      ...(Array.isArray(event.requires) ? event.requires : event.requires ? [event.requires] : []).map(r => `${label(r.path)} ${r.op === 'has' ? t`里有` : r.op} ${r.value}`),
    ].filter(Boolean)
    const kept = plan.entries.some(e => e.type === zh`事件` && e.event === index)
    return el('li', {}, [
      el('b', { text: event.name }),
      el('span', { text: ` ${event.when}` }),
      el('span', { class: 'plan-greet-state' }, [
        ...triggers.map(text => el('span', { class: 'chip quiet', text })),
        kept ? null : el('span', { class: 'hint', text: t`没有能用的触发条件，不会写进卡里` }),
      ]),
    ])
  }

  function characterCard(c, fields, plan) {
    const p = c.personality
    return el('div', { class: 'plan-char' }, [
      el('div', { class: 'plan-char-head' }, [el('b', { text: c.name }), el('span', { class: `tag${c.kind === 'npc' ? ' off' : ''}`, text: c.kind === 'npc' ? t`配角` : t`核心角色` }), c.aliases.length ? el('span', { class: 'hint', text: t`也叫 ${c.aliases.join(t`、`)}` }) : null]),
      fields([
        [t`身份`, [c.identity, c.age, c.gender].filter(Boolean).join(t`，`)],
        [t`和你`, c.relationship],
        [t`外貌`, c.appearance],
        [t`穿着`, c.outfit],
        [t`衣柜`, (c.wardrobe ?? []).map(one => (one.when ? t`${one.name}（${one.when}）` : one.name)).join(t`、`)],
        [t`性格`, [p.base && t`底色「${p.base}」`, p.main.length && t`主色调${p.main.map(m => t`「${m}」`).join('')}`, p.accent.length && t`点缀${p.accent.map(m => t`「${m}」`).join('')}`].filter(Boolean).join(t`，`)],
        [t`说话`, c.voice],
        [t`作用`, c.role],
        [t`几副面孔`, c.facets ? t`会写不同处境下判若两人的几面` : ''],
        [t`分阶段`, stagesLine(plan, c)],
      ]),
    ])
  }

  function entryRow(entry) {
    const [text, cls] = STRATEGY[entry.strategy] ?? ['', '']
    return el('li', {}, [
      el('div', { class: 'plan-entry-head' }, [el('b', { text: entry.name }), el('span', { class: `strategy ${cls}`, text: text }), el('span', { class: 'hint', text: POSITION[entry.position] })]),
      el('div', { class: 'plan-entry-sub' }, [entry.purpose, entry.strategy === 'keyword' && entry.keywords.length ? t`　关键词：${entry.keywords.join(t`、`)}` : ''].join('')),
    ])
  }

  function focusBrickFix(brick) {
    const key = brick === 'books' ? 'status' : 'bricks'
    const target = view.main.querySelector(`[data-forge-section="${key}"]`)
    if (target) {
      if ((brick === 'creation' || brick === 'events') && state.draft?.plan) {
        openBrickEditor(state.draft, brick)
        refreshBricksSection(state.draft)
        const cardNode = view.main.querySelector(`[data-brick="${brick}"]`)
        if (cardNode) {
          cardNode.scrollIntoView({ behavior: 'smooth', block: 'center' })
          cardNode.querySelector('input, textarea, select')?.focus()
          return
        }
      }
      target.scrollIntoView({ behavior: 'smooth', block: 'center' })
      const noteToggle = target.querySelector('header button')
      const note = target.querySelector('textarea.plan-note')
      if (brick !== 'books' && note?.hidden && noteToggle) noteToggle.click()
      else if (note && !note.hidden) note.focus()
      else target.querySelector('input, textarea, button')?.focus()
      return
    }
    view.planText?.focus()
  }

  const fillMissingBrick = guard(async brick => {
    const draft = state.draft
    if (!draft) return
    const next = await api(`/api/forge/${draft.id}/fill-bricks`, { method: 'POST', body: { bricks: [brick] } })
    apply(next)
  })

  const fixMissingBrick = guard(async brick => {
    const draft = state.draft
    if (!draft) return
    if (draft.stage !== 'plan') {
      const next = await api(`/api/forge/${draft.id}`, { method: 'PUT', body: { stage: 'plan' } })
      apply(next)
      await new Promise(resolve => requestAnimationFrame(resolve))
    }
    focusBrickFix(brick)
  })

  const cancelMissingBrick = guard(async brick => {
    const draft = state.draft
    if (!draft) return
    const next = await api(`/api/forge/${draft.id}`, { method: 'PUT', body: { cancelBricks: [brick] } })
    apply(next)
    toast(t`已取消积木「${brickLabel(brick)}」`)
  })

  /** Unified blocker banner shown on both plan and polish views when selected bricks lack valid config or compiled artifacts. */
  function missingBricksBanner(draft) {
    const missing = draft?.missingBricks ?? []
    if (!missing.length) return null
    const busy = Boolean(draft.job) || state.saving
    const allowPlanMutation = (!draft.job || isFillJob(draft.job)) && !state.saving
    return el('section', { class: 'plan-warn', 'data-missing-bricks': missing.join(',') }, [
      el('b', { text: t`以下玩法积木还缺内容，暂时不能写卡或发布：${missing.map(brickLabel).join(t`、`)}` }),
      el('p', { class: 'hint', style: 'margin:4px 0 8px', text: t`可以直接定向补齐、手动修正方案，或取消对应的积木后再继续。` }),
      el('ul', { class: 'plan-list', style: 'margin:0' }, missing.map(brick => el('li', { style: 'display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap' }, [
        el('span', {}, [el('b', { text: brickLabel(brick) }), el('span', { class: 'hint', text: t`（缺少可写入成品的配置或编译产物）` })]),
        el('div', { class: 'row', style: 'gap:6px;flex-wrap:wrap' }, [
          el('button', { type: 'button', class: 'btn small', disabled: busy, text: t`补齐这项`, onclick: () => fillMissingBrick(brick) }),
          el('button', { type: 'button', class: 'btn small ghost', disabled: !allowPlanMutation, text: t`手动修正`, onclick: () => fixMissingBrick(brick) }),
          el('button', { type: 'button', class: 'btn small ghost', disabled: !allowPlanMutation, text: t`取消此积木`, onclick: () => cancelMissingBrick(brick) }),
        ]),
      ]))),
    ])
  }

  function section(title, children, tone = '', sectionKey = '') {
    const note = el('textarea', { class: 'plan-note', rows: 2, placeholder: t`关于「${title}」想怎么改`, oninput: () => { state.notes.set(title, note.value); updateFoot() } })
    note.value = state.notes.get(title) ?? ''
    note.hidden = !note.value
    const toggle = el('button', { type: 'button', class: 'btn ghost small', text: t`提意见`, onclick: () => { note.hidden = !note.hidden; if (!note.hidden) note.focus() } })
    return el('section', { class: `plan-card ${tone}`, ...(sectionKey ? { 'data-forge-section': sectionKey } : {}) }, [el('header', {}, [el('h4', { text: title }), toggle]), ...children.filter(Boolean), note])
  }

  // ─── 动笔 ─────────────────────────────────────────────────────────────
  function writeView(draft) {
    const job = draft.job
    const steps = draft.writing.map(step => {
      const mark = { done: '✓', running: '', failed: '!', waiting: '' }[step.state]
      const extra = step.state === 'running' && job?.more ? t`写到上限，正在接着写（第 ${job.more} 次）` : step.state === 'running' && job?.chars ? t`已写 ${job.chars} 字` : step.state === 'failed' ? t`没写成` : step.by ? t`由 ${step.by} 重写` : ''
      return el('li', { class: step.state }, [el('span', { class: 'mark', text: mark }), el('span', { class: 'label', text: step.label }), extra ? el('span', { class: 'extra', text: extra }) : null])
    })
    const written = draft.card.entries.filter(e => e.content && e.type !== zh`状态`)
    const running = Boolean(job)
    // The whole of it as one bar: steps done, the one running half; striped while it runs.
    const done = draft.writing.filter(step => step.state === 'done').length + (running ? 0.5 : 0)
    const share = draft.writing.length ? Math.round((done / draft.writing.length) * 100) : 0
    const overall = el('div', { class: 'forge-progress-row' }, [
      el('div', { class: `forge-progress${running ? ' running' : ''}`, role: 'progressbar', 'aria-valuenow': String(share), 'aria-valuemin': '0', 'aria-valuemax': '100' }, el('i', { style: `width: ${share}%` })),
      (state.writeClock = el('span', { class: 'forge-clock', 'data-prefix': running ? t`第 ${Math.min(draft.writing.length, Math.floor(done) + 1)}/${draft.writing.length} 步 · ` : '', text: running ? t`第 ${Math.min(draft.writing.length, Math.floor(done) + 1)}/${draft.writing.length} 步 · ` + elapsed(job.startedAt) : t`${Math.floor(done)}/${draft.writing.length} 步` })),
    ])
    return el('div', { class: 'forge-write' }, [
      el('h3', { class: 'forge-hero', text: running ? t`正在写这张卡` : draft.error ? t`写到一半停下了` : t`还差几步` }),
      overall,
      el('p', { class: 'forge-lead', text: running ? t`按方案一步步写：先写世界和角色，后面的参照前面的保持一致；最后检查一遍套话和前后矛盾。可以关掉窗口，回来再看。` : t`已经写好的部分都留着，从停下的地方接着写。` }),
      investigatorPanel(draft),
      missingBricksBanner(draft),
      el('ol', { class: 'write-steps' }, steps),
      draft.error ? el('div', { class: 'forge-error' }, [el('p', { text: draft.error.message }), running ? null : otherModel(draft.error)]) : null,
      el('div', { class: 'row' }, [
        running ? el('button', { type: 'button', class: 'btn', text: t`停下`, onclick: () => stopJob() }) : el('button', { type: 'button', class: 'btn primary', text: t`接着写`, onclick: () => startWrite() }),
      ]),
      written.length ? el('p', { class: 'hint', text: t`已写好：${written.map(e => e.name).join(t`、`)}` }) : null,
    ])
  }

  // ─── 打磨与头像 ───────────────────────────────────────────────────────
  // ─── 剧本 ───────────────────────────────────────────────────────────────
  // The card's 剧本, written with the guide (its settings in full: scenes, endings and their kinds, forks, side lines,
  // chapters, tone, what to leave out, the opening it goes on from; an outline first) and adjusted in the plot editor
  // (web/plot-edit.js), kept with the draft and saved with the card. A card needs none.
  const plotUi = () => import('/plot-edit.js')
  const reloadDraft = async () => {
    if (state.draft) apply(await api(`/api/forge/${state.draft.id}`))
  }
  const openDraftPlots = guard(async (options = {}) => {
    const draft = state.draft
    if (!draft) return
    const { openPlots } = await plotUi()
    await openPlots({ api, el, guard, toast, forge: draft.id, cardId: '', cardName: draft.plan?.name ?? '', onSaved: () => reloadDraft() }, options)
  })

  function plotStepView(draft) {
    const plots = draft.plots ?? []
    const busy = Boolean(draft.job)
    const mapOf = plot => {
      const box = el('div', { class: 'plot-preview', hidden: true })
      const toggle = el('button', { type: 'button', class: 'btn ghost small', text: t`路线图`, onclick: guard(async () => {
        box.hidden = !box.hidden
        if (box.hidden || box.childElementCount) return
        const [{ plotMap }, { startProgress }] = await Promise.all([import('/plot-map.js'), import('/shared/plot.js')])
        box.append(plotMap({ copy: plot, progress: startProgress(plot), spoiler: 'all' }, { el, guard, preview: true, onJump: () => {}, onSpoiler: () => {} }))
      }) })
      return { box, toggle }
    }
    const rows = plots.map(plot => {
      const main = plot.scenes.filter(scene => !scene.side)
      const map = mapOf(plot)
      return el('li', { class: 'forge-plot-row' }, [
        el('div', { class: 'forge-plot-main' }, [
          el('b', { text: plot.name }),
          plot.id === draft.defaultPlot ? el('span', { class: 'plot-badge', text: t`默认` }) : null,
          plot.intro ? el('p', { class: 'small', text: plot.intro }) : null,
          el('p', { class: 'muted small', text: [t`${main.length} 幕`, t`${main.filter(scene => scene.ending).length} 个结局`, plot.sides?.length ? t`${plot.sides.length} 条支线` : '', main.filter(scene => scene.exits.length > 1).length ? t`${main.filter(scene => scene.exits.length > 1).length} 处岔路` : ''].filter(Boolean).join(' · ') }),
        ].filter(Boolean)),
        el('div', { class: 'forge-plot-tools' }, [
          map.toggle,
          el('button', { type: 'button', class: 'btn small', text: t`调整`, disabled: busy, title: t`打开剧本编辑器：改每一幕、帮我写、问问向导改、撤销`, onclick: () => openDraftPlots({ open: plot.id }) }),
        ]),
        map.box,
      ])
    })
    return el('div', { class: 'forge-plot' }, [
      draft.error ? errorBlock(draft.error) : null,
      el('section', { class: 'plan-card' }, [
        el('header', {}, [el('h4', { text: t`剧本` })]),
        el('p', { class: 'hint', text: t`剧本让这张卡的故事按写好的路线走：一幕一幕往下，有岔路和结局，玩家开新对话时可以选，也可以不用。向导读你刚写好的这张卡来写，保存卡时一起存进去。` }),
        plots.length ? el('ul', { class: 'forge-plot-list' }, rows) : el('p', { class: 'hint', text: t`还没有剧本。` }),
        el('div', { class: 'row' }, [
          el('button', { type: 'button', class: 'btn primary', disabled: busy, text: plots.length ? t`再写一份…` : t`让向导写一份…`, title: t`写一句想法，再定几幕、几个结局和类型、岔路多少、要不要支线、分几章、基调、不要写的、从哪个开场白接着走；先出大纲，改到满意再写完整`, onclick: () => openDraftPlots({ write: true }) }),
          el('button', { type: 'button', class: 'btn', disabled: busy, text: t`自己写 / 导入 / 管理…`, title: t`剧本窗口：新建空白剧本自己写、导入剧本文件（也认 Twine 和 Ink）、设默认、删除`, onclick: () => openDraftPlots() }),
        ]),
      ]),
    ].filter(Boolean))
  }

  function polishView(draft) {
    const card = draft.card
    const busy = Boolean(draft.job)
    const working = target => busy && draft.job.step === target
    const checks = card.checks ?? []
    const byOrder = [...card.entries].sort((a, b) => a.order - b.order)
    return el('div', { class: 'forge-polish' }, [
      draft.job?.kind === 'fill-bricks' ? busyBlock(draft) : draft.error && draft.error.kind !== 'avatar' ? errorBlock(draft.error) : null,
      missingBricksBanner(draft),
      avatarHero(draft),
      el('section', { class: 'plan-card' }, [
        el('header', {}, [el('h4', { text: t`剧本` })]),
        el('p', { class: 'hint', text: draft.plots?.length ? t`这张卡有 ${draft.plots.length} 个剧本，保存时一起存进卡里。` : t`这张卡还没有剧本（可以不写）。` }),
        el('button', { type: 'button', class: 'btn small', disabled: busy, text: draft.plots?.length ? t`回去调整剧本` : t`去写剧本`, onclick: () => setStage('plot') }),
      ]),
      checks.length
        ? el('section', { class: 'plan-card lamp' }, [
            el('header', {}, [el('h4', { text: t`还有 ${checks.length} 处可能的套话` })]),
            el('p', { class: 'hint', text: t`程序按常见套话扫出来的，不一定都要改。点「按这条改」让向导改写那一段。` }),
            el('ul', { class: 'check-list' }, checks.slice(0, 20).map(hit => el('li', {}, [
              el('span', { class: 'check-where', text: pieceName(hit.target) }),
              el('span', { class: 'tag', text: LINT_TEXT.get(hit.label) ?? hit.label }),
              el('span', { class: 'check-text', text: `…${hit.excerpt}…` }),
              el('button', { type: 'button', class: 'btn ghost small', text: t`按这条改`, disabled: busy, onclick: () => rewrite(hit.target, zh`去掉这里的「${hit.label}」：「${hit.excerpt.trim()}」，换成具体的写法`) }),
            ]))),
          ])
        : el('p', { class: 'hint', text: card.issuesFound ? t`检查过了：向导挑出 ${card.issuesFound} 处毛病，已经改好。` : t`检查过了，没有发现常见的套话。` }),
      el('section', { class: 'plan-card' }, [
        el('header', {}, [el('h4', { text: t`开场白` })]),
        ...card.greetings.map((g, i) => {
          const own = greetingState(draft.plan, draft.plan.greetings[i])
          const title = g.title || t`开场 ${i + 1}`
          return pieceBlock({ target: zh`开场白${i + 1}`, title, text: g.text, reading: true, working: working(zh`开场白${i + 1}`), busy, head: own ? el('span', { class: 'piece-title' }, [el('b', { text: title }), own]) : null })
        }),
      ]),
      el('section', { class: 'plan-card' }, [
        el('header', {}, [el('h4', { text: t`世界书 · ${card.entries.length} 条` })]),
        el('p', { class: 'hint', text: t`按发给模型的顺序排列。点条目名展开；状态记录的几条由程序生成。` }),
        // 从小说开始: the book's own entries are not listed here; they go in when the card is saved.
        draft.source && draft.source.from !== 'crossbook' ? el('p', { class: 'hint', text: t`这张卡照「${draft.source.name}」做。上面是向导写的；书里记下的 ${draft.source.count} 个条目照下面选的那一档写进这张卡的世界书。保存后可以在「修改角色卡」里逐条改。` }) : null,
        draft.source ? el('p', { class: 'hint', text: t`名字只有一个字的条目会带上但先关着（一个字的关键词到处都会触发）。要用就在「修改角色卡」里给它加个长一点的关键词再打开。` }) : null,
        sourceRow(draft),
        ...byOrder.map(entry => entryBlock(entry, { busy, working: working(entry.name) })),
        worldbookExtractBar(draft),
      ]),
      valuesPreview(draft),
      newCharsExtractBar(draft, { voices: true }),
      el('section', { class: 'plan-card' }, [
        el('header', {}, [el('h4', { text: t`卡片信息` })]),
        pieceBlock({ target: 'description', title: t`角色描述（发给模型，几行速览）`, text: card.description, busy, noRewrite: true }),
        pieceBlock({ target: 'notes', title: t`创作者备注（给玩家看，不发给模型）`, text: card.creatorNotes, busy, noRewrite: true }),
      ]),
    ])
  }

  /**
   * 数值预览: sliders for the tracked numbers (and switches for yes/no values); at
   * each position the server renders the card's EJS as SillyTavern would and says
   * which stage each character is in, which events are in, and what the staged
   * entries read. No model call; the values are not saved anywhere.
   */
  function valuesPreview(draft) {
    const variables = draft.plan.tracking?.enabled ? draft.plan.tracking.variables.filter(v => v.type === 'number' || v.type === 'boolean') : []
    const dynamic = draft.card.entries.some(e => e.staged || e.type === zh`事件`)
    if (!variables.length || !dynamic) return null
    const values = (state.previewValues[draft.id] = state.previewValues[draft.id] ?? ({}))
    const out = el('div', { class: 'values-out', 'aria-live': 'polite' })
    let asked = 0
    let timer = null
    const show = async () => {
      const ask = ++asked
      const result = await api(`/api/forge/${draft.id}/preview`, { method: 'POST', body: { values } }).catch(error => ({ error }))
      if (ask !== asked || !out.isConnected) return
      if (result.error) return out.replaceChildren(el('p', { class: 'hint', text: result.error.message }))
      out.replaceChildren(...previewResult(result))
    }
    const later = () => {
      clearTimeout(timer)
      timer = setTimeout(show, 150)
    }
    const controls = variables.map(v => {
      if (v.type === 'boolean') {
        const box = el('input', { type: 'checkbox', checked: values[v.path] ?? /^(true|是|有|1)$/i.test(v.initial), onchange: () => { values[v.path] = box.checked; later() } })
        return el('label', { class: 'values-row' }, [el('span', { class: 'values-label', text: v.label || v.path }), box])
      }
      const [min, max] = rangeOf(v)
      const start = values[v.path] ?? (Number.isFinite(Number(v.initial)) && v.initial !== '' ? Number(v.initial) : min)
      const number = el('span', { class: 'values-number', text: String(start) })
      const slider = el('input', { type: 'range', min, max, step: max - min > 20 ? 1 : 'any', value: start, 'aria-label': v.label || v.path, oninput: () => {
        values[v.path] = Number(slider.value)
        number.textContent = slider.value
        later()
      } })
      return el('label', { class: 'values-row' }, [el('span', { class: 'values-label', text: v.label || v.path }), slider, number])
    })
    const reset = el('button', { type: 'button', class: 'btn ghost small', text: t`回到初始值`, onclick: () => {
      state.previewValues[draft.id] = {}
      state.shown = ''
      renderMain()
    } })
    show()
    return el('section', { class: 'plan-card values-preview' }, [
      el('header', {}, [el('h4', { text: t`数值预览` }), reset]),
      el('p', { class: 'hint', text: t`拖动看看数值到了不同程度时，模型拿到的是哪个性格阶段、哪些事件。只是预览，不改卡，也不调模型。` }),
      el('div', { class: 'values-controls' }, controls),
      out,
    ])
  }

  /** A tracked number's range from its 「0~100」 (or 0 to 100 when it says none). */
  function rangeOf(variable) {
    const found = /(-?\d+(?:\.\d+)?)\s*(?:~|～|-|—|到|至)\s*(-?\d+(?:\.\d+)?)/.exec(variable.range ?? '')
    const [min, max] = found ? [Number(found[1]), Number(found[2])] : [0, 100]
    const start = Number(variable.initial)
    return max > min ? [Math.min(min, Number.isFinite(start) ? start : min), Math.max(max, Number.isFinite(start) ? start : max)] : [0, 100]
  }

  function previewResult({ characters, events, entries }) {
    const parts = []
    if (characters.length) {
      parts.push(el('ul', { class: 'values-stages' }, characters.map(c => el('li', {}, [
        el('b', { text: c.name }),
        el('span', { class: 'tag', text: c.stage }),
        el('span', { class: 'hint', text: [c.main.length ? t`主色调 ${c.main.join(t`、`)}` : '', c.accent.length ? t`点缀 ${c.accent.join(t`、`)}` : ''].filter(Boolean).join(t`；`) }),
      ]))))
    }
    if (events.length) {
      parts.push(el('div', { class: 'values-events' }, [
        el('span', { class: 'hint', text: t`事件` }),
        ...events.map(e => el('span', {
          class: `chip${e.on ? '' : ' quiet off'}`,
          text: e.name,
          title: e.conditional
            ? e.on ? (e.keywords.length ? t`条件满足：对话里提到「${e.keywords.join(t`、`)}」时出现` : t`条件满足：每轮都在`) : t`条件还不满足，不会出现`
            : t`没有数值条件：对话里提到「${e.keywords.join(t`、`)}」时出现`,
        })),
      ]))
    }
    for (const entry of entries) {
      parts.push(el('details', { class: 'values-entry' }, [el('summary', { text: t`${entry.name}（此时发给模型的样子）` }), el('pre', { text: entry.text })]))
    }
    return parts
  }

  async function refreshActors() {
    const actorsRes = await api('/api/actors').catch(() => null)
    if (Array.isArray(actorsRes?.actors)) state.actors = actorsRes.actors
    return state.actors
  }

  /** Actors in library matching a planned character by name or alias (hint only — never auto-linked). */
  function actorNamesakesFor(char, actors = state.actors) {
    const ownNames = new Set([char?.name, ...(char?.aliases ?? [])].map(s => String(s ?? '').trim().toLowerCase()).filter(Boolean))
    if (!ownNames.size) return []
    return (actors ?? []).filter(a => [a?.name, ...(a?.aliases ?? [])].some(s => ownNames.has(String(s ?? '').trim().toLowerCase())))
  }

  /**
   * Reusable per-character cast destination panel ("新建人物" / "关联已有" / "仅留本剧").
   * Shared by both the inline Forge bar and the pre-save confirmation dialog for new stories.
   */
  function buildCastPlanPanel(draft, { voices = false } = {}) {
    const chars = draft?.plan?.characters ?? []
    if (!chars.length) return null
    const actors = state.actors ?? []
    const actorsById = new Map(actors.map(a => [a.id, a]))
    const bindings = Array.isArray(draft?.castBindings) ? draft.castBindings : []
    const boundIds = new Set([...(draft?.actorIds ?? []), draft?.playerActorId].filter(Boolean))
    const errBox = el('p', { class: 'hint forge-cast-error', hidden: true })
    let voiceRows = new Map((draft.npcVoiceRows ?? []).map(row => [row.key, row]))
    let aiVoiceControl = null
    const castingLanguage = () => aiVoiceControl?.querySelector('[data-voice-pick-scope="language"]')?.value

    const rows = chars.map(c => {
      const key = String(c.id || c.name || '').trim()
      const namesakes = actorNamesakesFor(c, actors)
      const savedBinding = bindings.find(b => b.key === key) ?? (!c.id ? bindings.find(b => b.name && b.name === c.name) : null) ?? null
      const savedValid = savedBinding && (savedBinding.mode === 'local' || (savedBinding.actorId && actorsById.has(savedBinding.actorId)))
      const boundNamesake = namesakes.find(a => boundIds.has(a.id)) ?? null

      let initMode = 'create'
      let initActorId = namesakes[0]?.id ?? actors[0]?.id ?? ''
      let initKind = 'npc'
      let initLinkConfirmed = false

      if (savedBinding?.confirmed && savedValid) {
        initMode = savedBinding.mode
        initKind = savedBinding.kind === 'pc' ? 'pc' : 'npc'
        if (savedBinding.mode === 'link') {
          initActorId = savedBinding.actorId
          initLinkConfirmed = true
        }
      } else if (boundNamesake) {
        initMode = 'link'
        initActorId = boundNamesake.id
        initKind = boundNamesake.kind === 'pc' ? 'pc' : 'npc'
        initLinkConfirmed = true
      }

      const modeSel = el('select', { class: 'forge-cast-mode', 'aria-label': t`${c.name} 去向` }, [
        el('option', { value: 'create', text: t`新建人物`, selected: initMode === 'create' }),
        el('option', { value: 'link', text: t`关联已有`, selected: initMode === 'link', disabled: !actors.length }),
        el('option', { value: 'local', text: t`仅留本剧`, selected: initMode === 'local' }),
      ])
      const roleSel = el('select', { class: 'forge-cast-role', 'aria-label': t`${c.name} 角色定位` }, [
        el('option', { value: 'npc', text: 'NPC', selected: initKind !== 'pc' }),
        el('option', { value: 'pc', text: t`主角 PC`, selected: initKind === 'pc' }),
      ])

      const sortedActors = [
        ...namesakes,
        ...actors.filter(a => !namesakes.some(n => n.id === a.id)),
      ]
      const actorSel = el('select', { class: 'forge-cast-actor', 'aria-label': t`${c.name} 关联人物卡` }, sortedActors.length
        ? sortedActors.map(a => {
            const isNamesake = namesakes.some(n => n.id === a.id)
            const roleTag = a.kind === 'pc' ? 'PC' : 'NPC'
            return el('option', {
              value: a.id,
              text: isNamesake ? t`${a.name}（${roleTag} · 同名参考）` : t`${a.name}（${roleTag}）`,
              selected: a.id === initActorId,
            })
          })
        : [el('option', { value: '', text: t`人物库暂无可用人物` })])
      const linkCheck = el('input', { type: 'checkbox', class: 'forge-link-confirm', checked: initLinkConfirmed })
      const linkCheckText = el('span')
      const linkBox = el('div', { class: 'forge-cast-link-box' }, [
        actorSel,
        el('label', { class: 'forge-cast-link-check' }, [linkCheck, linkCheckText]),
      ])

      const boundDoneTag = savedValid && (savedBinding.mode === 'create' || savedBinding.mode === 'link') && savedBinding.actorId
        ? el('span', { class: 'tag', text: savedBinding.mode === 'create' ? t`已新建并绑定` : t`已关联绑定` })
        : null
      const namesakeHint = namesakes.length
        ? el('div', {
            class: 'forge-cast-namesake hint',
            text: t`提示：人物库已有同名/同别名「${namesakes.map(a => a.name).join(t`、`)}」（新建将创建新卡；如需关联请切到「关联已有」并打勾确认）`,
          })
        : null

      const canSetVoice = () => voices && voiceRows.has(key) && (modeSel.value === 'local' || roleSel.value !== 'pc')
      const currentVoice = () => {
        const saved = voiceRows.get(key)
        const selected = modeSel.value === 'link' && linkCheck.checked && actorsById.get(actorSel.value)
        // Pending bindings have not reached the draft yet. Treat their original voice as assigned, too.
        if (saved && selected?.voice && saved.origin !== 'story' && saved.voiceActorId !== selected.id) return { ...saved, voice: selected.voice, origin: 'actor' }
        return saved
      }
      const voiceState = voices ? el('span', { class: 'forge-cast-voice-state' }) : null
      const preview = voices && previewCastVoice ? el('button', {
        type: 'button', class: 'btn ghost small forge-cast-voice-preview', text: t`试听`,
        'aria-label': t`试听${c.name}的音色`, onclick: () => previewCastVoice(preview, currentVoice()?.voice || '', castingLanguage()),
      }) : null
      const editVoice = voices && createVoicePicker ? el('button', {
        type: 'button', class: 'btn small forge-cast-voice-edit', disabled: Boolean(draft.job),
        onclick: () => editNpcVoice(draft.id, currentVoice(), updateVoiceRows, castingLanguage),
      }) : null
      const voiceBox = voices ? el('div', { class: 'forge-cast-voice' }, [voiceState, preview, editVoice].filter(Boolean)) : null
      const syncVoice = () => {
        if (!voiceBox) return
        voiceBox.hidden = !canSetVoice()
        const info = currentVoice()
        if (voiceBox.hidden || !info) return
        const voice = info.voice
        voiceState.textContent = voice ? castVoiceName?.(voice) || voice : info.keepDefault ? t`同对白音色` : t`未配音`
        voiceState.title = info.origin === 'actor' ? t`沿用人物卡音色 · ${voice}` : voice || ''
        if (preview) preview.disabled = Boolean(draft.job) || !voice
        if (editVoice) editVoice.textContent = voice ? t`更换音色` : t`选择音色`
      }

      const syncRow = () => {
        const mode = modeSel.value
        roleSel.hidden = mode === 'local'
        linkBox.hidden = mode !== 'link'
        const chosen = actorsById.get(actorSel.value)
        linkCheckText.textContent = chosen
          ? t`确认关联已有「${chosen.name}」并参演本剧（不覆盖其基础人设）`
          : t`确认关联选定人物并参演本剧`
        syncVoice()
        aiVoiceControl?.refreshScope?.()
      }
      actorSel.addEventListener('change', () => {
        const chosen = actorsById.get(actorSel.value)
        if (chosen) roleSel.value = chosen.kind === 'pc' ? 'pc' : 'npc'
        // Switching to a different actor requires fresh explicit confirmation unless it matches the already confirmed bound one.
        linkCheck.checked = Boolean(savedValid && savedBinding.mode === 'link' && savedBinding.actorId === actorSel.value && savedBinding.confirmed)
        errBox.hidden = true
        syncRow()
      })
      modeSel.addEventListener('change', () => {
        errBox.hidden = true
        syncRow()
      })
      linkCheck.addEventListener('change', () => { errBox.hidden = true; syncRow() })
      roleSel.addEventListener('change', () => { errBox.hidden = true; syncRow() })
      syncRow()

      const row = el('div', { class: 'forge-cast-row', 'data-char-key': key }, [
        el('div', { class: 'forge-cast-head' }, [
          el('div', { class: 'forge-cast-who' }, [
            el('b', { text: c.name }),
            el('span', { class: 'tag off', text: c.kind === 'core' ? t`核心` : t`配角` }),
            boundDoneTag,
            c.identity ? el('span', { class: 'hint', text: c.identity }) : null,
          ].filter(Boolean)),
          el('div', { class: 'forge-cast-controls' }, [modeSel, roleSel]),
          voiceBox,
        ].filter(Boolean)),
        linkBox,
        namesakeHint,
        voices && c.looks_tags ? el('details', { class: 'forge-cast-looks hint' }, [
          el('summary', { text: t`立绘外观` }),
          el('p', { text: [c.looks_tags, c.outfit_tags].filter(Boolean).join(' · ') }),
        ]) : null,
      ].filter(Boolean))

      return { char: c, key, modeSel, roleSel, actorSel, linkCheck, row, canSetVoice, currentVoice, syncVoice }
    })

    const validate = () => {
      const pcActorOrKey = new Set()
      for (const r of rows) {
        const mode = r.modeSel.value
        if (mode === 'link') {
          if (!r.actorSel.value) return t`请为「${r.char.name}」选择要关联的人物卡，或改为「新建人物」「仅留本剧」`
          if (!r.linkCheck.checked) return t`请勾选确认「${r.char.name}」关联已有角色卡后再继续`
        }
        if (mode !== 'local' && r.roleSel.value === 'pc') {
          pcActorOrKey.add(mode === 'link' ? `actor:${r.actorSel.value}` : `create:${r.key}`)
        }
      }
      if (pcActorOrKey.size > 1) return t`一个故事只能设定 1 位主角 PC，请把多余角色改回 NPC`
      return ''
    }

    const collectItems = () => rows.map(r => {
      const mode = r.modeSel.value
      const kind = r.roleSel.value === 'pc' ? 'pc' : 'npc'
      return {
        key: r.key,
        name: r.char.name,
        mode,
        kind,
        ...(mode === 'link' ? { actorId: r.actorSel.value, confirmed: r.linkCheck.checked } : {}),
      }
    })

    const commit = async () => {
      const msgText = validate()
      if (msgText) {
        errBox.textContent = msgText
        errBox.hidden = false
        throw new Error(msgText)
      }
      errBox.hidden = true
      const res = await api(`/api/forge/${draft.id}/actors`, {
        method: 'POST',
        body: { items: collectItems(), bindToDraft: true },
      })
      await refreshActors()
      await onActorsChanged?.()
      if (res.draft) apply(res.draft)
      return res
    }

    const node = el('div', { class: 'forge-cast-panel' }, [
      el('div', { class: 'forge-cast-list' }, rows.map(r => r.row)),
      errBox,
    ])
    // Updating a voice must preserve the unconfirmed destination, role and link controls on this form.
    function updateVoiceRows(next) {
      const current = state.draft
      if (current?.id !== draft.id || current.stage !== 'polish' || current.updatedAt > next.updatedAt) return
      if (!node.isConnected) { apply(next); return }
      voiceRows = new Map((next.npcVoiceRows ?? []).map(row => [row.key, row]))
      for (const row of rows) row.syncVoice()
      state.draft = next
      state.shown = mainKey(next)
      updateFoot()
      aiVoiceControl?.refreshScope?.()
    }
    const unvoiced = () => rows.filter(row => {
      const info = row.currentVoice()
      return row.canSetVoice() && !info.voice && !info.keepDefault
    })
    if (voices && createAiVoiceControl && draft.npcVoiceRows?.length && !draft.job) aiVoiceControl = createAiVoiceControl({
      kind: 'cast', draftId: draft.id,
      getTargets: () => unvoiced().map(({ key, char }) => {
        const personality = typeof char.personality === 'string' ? char.personality
          : [char.personality?.base, ...(char.personality?.main ?? []), ...(char.personality?.accent ?? [])].filter(Boolean).join(t`、`)
        const profile = [char.identity, char.gender, char.age ? t`年龄 ${char.age}` : '', char.voice, personality, char.role, char.relationship].filter(Boolean).join(' · ')
        return { key, name: char.name, profile }
      }),
      onApply: async (picks, scope) => {
        if (!node.isConnected || !dialog.open || state.draft?.id !== draft.id || state.draft.stage !== 'polish') return 0
        const allowed = new Set(unvoiced().map(row => row.key))
        const fillMissingRosterVoices = picks.filter(pick => allowed.has(pick.key))
        if (!fillMissingRosterVoices.length) return 0
        const next = await api(`/api/forge/${draft.id}`, { method: 'PUT', body: { fillMissingRosterVoices, voicePickScope: scope } })
        updateVoiceRows(next)
        return next.filledVoiceCount
      },
    })
    return { node, rows, errBox, validate, collectItems, commit, aiVoiceControl }
  }

  /** Allow previewing & binding all planned characters via 新建人物 / 关联已有 / 仅留本剧. */
  function newCharsExtractBar(draft, { voices = false } = {}) {
    const panel = buildCastPlanPanel(draft, { voices })
    if (!panel) return null
    const applyBtn = el('button', {
      type: 'button',
      class: 'btn small primary',
      text: t`✨ 确认存入人物库`,
      onclick: guard(async () => {
        const res = await panel.commit()
        const count = (res.created?.length ?? 0) + (res.linked?.length ?? 0)
        toast(count ? t`已更新 ${count} 位角色的人物库绑定（新建 ${res.created?.length ?? 0}，关联 ${res.linked?.length ?? 0}）` : t`已更新角色去向设定（仅留本剧）`)
      }),
    })
    return el('div', { class: 'plan-card lamp forge-cast-bar', ...(voices ? { 'data-forge-section': 'cast' } : {}) }, [
      el('div', { class: 'row', style: 'justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap' }, [
        el('div', { style: 'min-width:0;flex:1 1 220px' }, [
          el('b', { text: voices ? t`登场人物` : t`角色去向与存入人物库` }),
          el('p', { class: 'hint', style: 'margin:2px 0 0', text: voices ? t`选择人物去向，给 NPC 配音。音色随草稿保存，保存故事后用于朗读。` : t`人物库保存基础人设；立绘、LoRA、音色与阶段关系由本故事保存。同名只作提示，关联已有卡需打勾确认。` }),
        ]),
        applyBtn,
      ]),
      panel.aiVoiceControl, panel.node,
    ].filter(Boolean))
  }

  const editNpcVoice = guard(async (draftId, row, onSaved = apply, getLanguage = null) => {
    let value = row.voice
    const picker = await createVoicePicker({ value, empty: t`同对白音色`, getLanguage, onChange: voice => { value = voice } })
    if (!dialog.open || state.draft?.id !== draftId || state.draft.stage !== 'polish') return
    const cancel = el('button', { type: 'button', class: 'btn ghost', text: t`取消`, onclick: () => sheet.close() })
    const save = el('button', { type: 'button', class: 'btn primary', text: t`保存到草稿`, onclick: guard(async () => {
      save.disabled = cancel.disabled = true
      try {
        if (value !== row.voice) {
          const next = await api(`/api/forge/${draftId}`, { method: 'PUT', body: { rosterVoice: { key: row.key, voice: value } } })
          if (state.draft?.id === draftId) onSaved(next)
        }
        sheet.close()
      } finally {
        save.disabled = cancel.disabled = false
      }
    }) })
    const sheet = el('dialog', { class: 'dialog', 'aria-label': t`NPC 音色`, oncancel: event => { if (save.disabled) event.preventDefault() } }, [
      el('h2', { text: row.name }), picker, el('div', { class: 'row end' }, [cancel, save]),
    ])
    document.body.append(sheet)
    sheet.addEventListener('close', () => sheet.remove(), { once: true })
    sheet.showModal()
  })

  /** Extract the plan/written lore entries into a reusable standalone worldbook in the user's library. */
  function worldbookExtractBar(draft) {
    if (!draft?.plan && !draft?.card) return null
    const already = Boolean(draft.extractedBookId)
    return el('div', { class: 'plan-card lamp', style: 'display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-top:8px' }, [
      el('span', { class: 'hint', text: already ? t`已沉淀一份独立世界书并挂载，修改设定后可点击同步更新，供其他故事复用。` : t`可将本故事的世界观、地点、势力与设定词条沉淀为独立世界书，供其他故事复用。` }),
      el('button', {
        type: 'button',
        class: 'btn small primary',
        text: already ? t`🔄 同步更新独立世界书` : t`📚 沉淀为独立世界书`,
        onclick: guard(async () => {
          const res = await api(`/api/forge/${draft.id}/worldbook`, { method: 'POST', body: { mount: true } })
          await onBooksChanged?.()
          if (res.draft) apply(res.draft)
          toast(t`已沉淀世界书「${res.book?.name || ''}」（${res.entryCount ?? 0} 条词条）`)
        }),
      }),
    ])
  }

  /** Who goes into 配图与朗读 → 角色名册 when the card is saved, and how they look there. */
  function rosterPreview(plan) {
    const cast = plan.characters.filter(c => c.looks_tags)
    if (!cast.length) return null
    return el('section', { class: 'plan-card' }, [
      el('header', {}, [el('h4', { text: t`角色名册` })]),
      el('p', { class: 'hint', text: t`保存时写进「配图与朗读 → 角色名册」：配图和视觉小说的立绘按这里的长相画。再次保存时，新角色会加进去，名册里已有的人，你在配图里改过的地方不会被覆盖。` }),
      el('dl', { class: 'plan-fields' }, cast.flatMap(c => [el('dt', { text: c.name }), el('dd', { text: [c.looks_tags, c.outfit_tags, ...(c.wardrobe ?? []).map(one => `${one.name}${one.when ? t`（${one.when}）` : ''} ${one.tags}`)].filter(Boolean).join(' · ') })])),
    ])
  }

  /** One editable piece: an opening, an entry's text, or a card field. */
  function pieceBlock({ target, title, text, reading = false, working = false, busy = false, noRewrite = false, head = null }) {
    const editing = state.editing === target
    const noting = state.noteFor === target
    const body = editing
      ? (() => {
          const box = el('textarea', { class: 'piece-edit', rows: Math.min(24, Math.max(6, text.split('\n').length + 2)) })
          const kept = state.editText
          box.value = kept?.draftId === state.draft?.id && kept.target === target ? kept.text : text
          box.addEventListener('input', () => (state.editText = { draftId: state.draft?.id, target, text: box.value }))
          return el('div', {}, [
            box,
            el('div', { class: 'row end' }, [
              el('button', { type: 'button', class: 'btn ghost small', text: t`取消`, onclick: () => { state.editing = null; state.editText = null; state.shown = ''; renderMain() } }),
              el('button', { type: 'button', class: 'btn small primary', text: t`保存修改`, onclick: () => saveEdit(target, box.value) }),
            ]),
          ])
        })()
      : reading && text
        ? el('div', { class: 'piece-read' }, text.split(/\n+/).filter(Boolean).map(p => el('p', { text: p })))
        : el('div', { class: reading ? 'piece-read' : 'piece-text', text: text || t`（空）` })
    const note = noting
      ? (() => {
          const input = el('input', { type: 'text', class: 'piece-note', placeholder: t`想怎么改，比如：再短一点；她不该这么快就信任你`, onkeydown: event => { if (event.key === 'Enter' && !event.isComposing) rewrite(target, input.value) } })
          input.value = state.noteText
          input.addEventListener('input', () => (state.noteText = input.value))
          queueMicrotask(() => input.focus())
          return el('div', { class: 'piece-noting' }, [input, el('button', { type: 'button', class: 'btn small primary', text: t`重写`, onclick: () => rewrite(target, input.value) }), el('button', { type: 'button', class: 'btn ghost small', text: t`算了`, onclick: () => { state.noteFor = null; state.shown = ''; renderMain() } })])
        })()
      : null
    const tools = editing || noting
      ? null
      : el('div', { class: 'piece-tools' }, [
          working ? el('span', { class: 'forge-working' }, [el('span', { class: 'dots' }), t`正在重写…`]) : null,
          el('button', { type: 'button', class: 'btn ghost small', text: t`编辑`, disabled: busy, onclick: () => { state.editing = target; state.editText = null; state.noteFor = null; state.shown = ''; renderMain() } }),
          noRewrite ? null : el('button', { type: 'button', class: 'btn ghost small', text: t`按意见重写`, disabled: busy, onclick: () => { state.noteFor = target; state.noteText = ''; state.editing = null; state.editText = null; state.shown = ''; renderMain() } }),
        ])
    return el('div', { class: `piece${working ? ' working' : ''}` }, [el('div', { class: 'piece-head' }, [head ?? el('b', { text: title }), tools]), note, body])
  }

  function entryBlock(entry, { busy, working }) {
    const [text, cls] = STRATEGY[entry.strategy] ?? ['', '']
    const open = state.open.has(entry.name) || state.editing === entry.name || state.noteFor === entry.name || working
    const generated = entry.type === zh`状态`
    const head = el('button', { type: 'button', class: 'entry-toggle', 'aria-expanded': String(open), onclick: () => { open ? state.open.delete(entry.name) : state.open.add(entry.name); state.shown = ''; renderMain() } }, [
      el('b', { text: entry.name }),
      el('span', { class: `strategy ${cls}`, text }),
      el('span', { class: 'hint', text: POSITION[entry.position] }),
      entry.strategy === 'keyword' ? el('span', { class: 'hint', text: t`关键词：${entry.keywords.join(t`、`)}` }) : null,
      open ? null : el('span', { class: 'hint', text: t`${entry.content.length} 字` }),
    ])
    if (!open) return el('div', { class: 'piece folded' }, [el('div', { class: 'piece-head' }, [head])])
    return pieceBlock({ target: entry.name, title: entry.name, text: entry.content, busy, working, noRewrite: generated, head })
  }

  function avatarHero(draft) {
    const card = draft.card
    const plan = draft.plan
    const drawing = draft.job?.kind === 'avatar'
    const picture = card.avatar
      ? el('img', { class: 'hero-img', src: `/api/forge/${draft.id}/avatar?t=${encodeURIComponent(card.avatar.at)}`, alt: t`${plan.name}的头像` })
      : el('div', { class: 'hero-img blank' }, [el('span', { text: [...plan.name][0] ?? '?' })])
    const scene = el('textarea', { class: 'hero-scene', rows: 3, placeholder: 'English tags for the picture: 1girl, wet hair, raincoat, convenience store, night, rain' })
    // An uploaded picture has no scene of its own: show the plan's.
    scene.value = state.avatarDesc ?? (card.avatar?.description || plan.avatar.tags)
    scene.addEventListener('input', () => (state.avatarDesc = scene.value))
    const upload = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', hidden: true, onchange: () => uploadAvatar(upload.files[0]) })
    const error = draft.error?.kind === 'avatar' ? el('p', { class: 'hint warn', text: draft.error.message }) : null
    return el('section', { class: 'forge-hero-card' }, [
      el('div', { class: `hero-frame${drawing ? ' drawing' : ''}` }, [picture, drawing ? el('span', { class: 'hero-busy' }, [el('span', { class: 'dots' }), t`正在画…`]) : null]),
      el('div', { class: 'hero-body' }, [
        el('p', { class: 'plan-name', text: plan.name }),
        plan.summary ? el('p', { class: 'plan-summary', text: plan.summary }) : null,
        el('p', { class: 'hint', text: card.avatar ? t`头像${card.avatar.source === 'upload' ? t`是你上传的` : t`由 ${card.avatar.backend || t`画图后端`} 画`}。` : t`还没有头像：用「配图」里设好的画图方式画一张，或者上传一张；都没有的话，保存时会做一张带名字的头像。` }),
        el('label', { class: 'hero-label', text: t`画面描述` }),
        scene,
        error,
        el('div', { class: 'row' }, [
          drawing
            ? el('button', { type: 'button', class: 'btn', text: t`停下`, onclick: () => stopJob() })
            : el('button', { type: 'button', class: 'btn', text: card.avatar ? t`换一张` : t`画头像`, disabled: Boolean(draft.job), onclick: () => drawAvatar(scene.value) }),
          el('button', { type: 'button', class: 'btn ghost', text: t`上传图片`, disabled: Boolean(draft.job), onclick: () => upload.click() }),
          upload,
        ]),
        // 抽图历史: the avatars it had before; one taken back is the avatar, the one now joins them.
        historyStrip(el, (card.avatarHistory ?? []).map(entry => ({ ...entry, src: `/api/forge/${draft.id}/history/${entry.file}` })), {
          title: t`以前的头像`,
          onPick: item => takeKeptAvatar(item),
          onRemove: item => dropKeptAvatar(item),
        }),
      ]),
    ])
  }

  /** A name card for a card without a picture: the first character large, on a quiet colour from the name. */
  function nameCard(name) {
    const canvas = document.createElement('canvas')
    canvas.width = 512
    canvas.height = 768
    const g = canvas.getContext('2d')
    const hues = [198, 28, 160, 340, 255, 45]
    const hue = hues[[...name].reduce((sum, ch) => sum + ch.codePointAt(0), 0) % hues.length]
    g.fillStyle = `hsl(${hue} 26% 20%)`
    g.fillRect(0, 0, 512, 768)
    g.fillStyle = `hsl(${hue} 50% 72% / .16)`
    g.beginPath()
    g.arc(372, 210, 128, 0, Math.PI * 2)
    g.fill()
    g.fillStyle = `hsl(${hue} 30% 92%)`
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    g.font = '600 230px "Noto Serif SC", "Source Han Serif SC", "Songti SC", serif'
    g.fillText([...name][0] ?? '?', 256, 400)
    g.font = '500 44px "Noto Serif SC", "Source Han Serif SC", "Songti SC", serif'
    g.fillText([...name].slice(0, 10).join(''), 256, 640)
    return canvas.toDataURL('image/png')
  }

  // ─── Actions ──────────────────────────────────────────────────────────
  const start = guard(async () => {
    if (state.bookPick) return
    const text = state.idea.trim() || state.originalOpening?.query || ''
    if (!text && !state.references.length && !state.worldbookIds.length && !state.referenceBookIds.length && !state.originalOpening) {
      toast(t`先说说你想要一张什么样的卡，一句话也行`)
      return
    }
    await offerCopy(text, state.references, changeHomeMode)
    const original = state.originalOpening
    const draft = await api('/api/forge', { method: 'POST', body: { text, model: state.homeModel, options: state.options, references: state.references, actorIds: state.actorIds, playerActorId: state.playerActorId, worldbookIds: state.worldbookIds, referenceBookIds: state.referenceBookIds,
      ...(original ? { originalOpening: { bookId: original.bookId, previewId: original.previewId, characterId: original.characterId } } : {}) } })
    state.idea = ''
    state.originalOpening = null
    state.originalSearch = null
    state.ideas = []
    state.references = []
    state.actorIds = []
    state.playerActorId = ''
    state.worldbookIds = []
    state.referenceBookIds = []
    state.bookPick = false
    state.homeReading = ''
    apply(draft)
  })

  // 附文件: on a draft they go onto it; before there is one the page keeps what the server read of them.
  const addFiles = guard(async () => {
    const files = [...view.file.files]
    view.file.value = ''
    for (const file of files) {
      const body = await referenceBody(file)
      let added
      if (state.draft) {
        const before = new Set((state.draft.references ?? []).map(item => item.id))
        apply(await api(`/api/forge/${state.draft.id}/references`, { method: 'POST', body }))
        added = (state.draft.references ?? []).find(item => !before.has(item.id))
      } else {
        added = await api('/api/forge/references', { method: 'POST', body: { ...body, have: state.references.map(item => item.chars) } })
        state.references.push(added)
        redrawHome()
      }
      // A novel attached whole is read only at its start: said out loud, with where a long one goes.
      if (added && cutShort(added)) toast(cutShortNote(added), 12000)
    }
  })

  const toggleReading = guard(async item => {
    if (state.readingRef === item.id) return closeReading()
    const { text } = await api(`/api/forge/${state.draft.id}/references/${item.id}`)
    state.readingRef = item.id
    view.refText.replaceChildren(el('pre', { text }))
    view.refText.hidden = false
  })

  const dropReference = guard(async item => apply(await api(`/api/forge/${state.draft.id}/references/${item.id}`, { method: 'DELETE' })))

  function toggleHomeReading(item) {
    state.homeReading = state.homeReading === item.id ? '' : item.id
    redrawHome()
  }

  function dropHomeReference(item) {
    state.references = state.references.filter(other => other !== item)
    redrawHome()
  }

  /** The home view again, with what was typed (it lives in state.idea). */
  function redrawHome() {
    if (state.draft) return
    state.shown = ''
    renderMain()
  }

  // 给我灵感 / 换一批: a few ideas from the model, none of the ones shown before.
  const inspire = guard(async () => {
    state.ideasBusy = true
    redrawHome()
    try {
      const { ideas } = await api('/api/forge/ideas', { method: 'POST', body: { model: state.homeModel, options: state.options, exclude: state.ideasSeen } })
      state.ideas = ideas
      state.ideasSeen = [...state.ideasSeen, ...ideas.map(item => item.title)].slice(-40)
    } finally {
      state.ideasBusy = false
      redrawHome()
    }
  })

  // 交给 Cica: one idea, put in the box as if picked, ready to start.
  const askCica = guard(async () => {
    state.cicaBusy = true
    redrawHome()
    try {
      const { ideas } = await api('/api/forge/ideas', { method: 'POST', body: { model: state.homeModel, options: state.options, exclude: state.ideasSeen, count: 1 } })
      const [item] = ideas
      state.idea = t`${item.title}：${item.pitch}`
      state.ideasSeen = [...state.ideasSeen, item.title].slice(-40)
    } finally {
      state.cicaBusy = false
      redrawHome()
    }
  })

  const send = guard(async () => {
    const draft = state.draft
    if (view.send.disabled) return
    const body = { text: view.composer.value.trim(), picks: picksList() }
    await offerCopy(body.text, draft.references ?? [], changeDraftMode)
    const next = await api(`/api/forge/${draft.id}/say`, { method: 'POST', body })
    view.composer.value = ''
    apply(next)
  })

  const makePlan = guard(async (variants = false) => {
    const draft = state.draft
    if (draft.brief.readiness < 50 && !confirm(t`关键的设定还没聊清楚，现在出方案，向导会补很多它自己的设想。还是现在出？`)) return
    // Words typed but not sent still count.
    if (view.composer.value.trim() || picksList().length) {
      if (!confirm(t`输入框里还有没发出去的话。先出方案的话，这些不会算进去。继续？`)) return
    }
    apply(await api(`/api/forge/${draft.id}/plan`, { method: 'POST', body: { variants } }))
  })

  const revise = guard(async () => {
    const notes = [...state.notes.entries()].filter(([, text]) => text.trim()).map(([section, text]) => ({ section, text }))
    const next = await api(`/api/forge/${state.draft.id}/revise`, { method: 'POST', body: { text: state.planText, notes } })
    state.notes = new Map()
    state.planText = view.planText.value = ''
    apply(next)
  })

  async function refreshOnMissingBricks(error, draftId) {
    if (!Array.isArray(error?.missingBricks) || state.draft?.id !== draftId) return
    const latest = await api(`/api/forge/${draftId}`).catch(() => null)
    if (latest && state.draft?.id === draftId) apply(latest)
  }

  // `model`: 换这个模型重写, another model for this retry only.
  const retry = guard(async (model = '') => {
    const draftId = state.draft?.id
    try {
      apply(await api(`/api/forge/${draftId}/retry`, { method: 'POST', body: model ? { model } : {} }))
    } catch (error) {
      await refreshOnMissingBricks(error, draftId)
      throw error
    }
  })
  const undo = guard(async () => {
    if (!confirm(t`撤回你上一次的回答和向导对它的回复？`)) return
    apply(await api(`/api/forge/${state.draft.id}/undo`, { method: 'POST' }))
  })
  const stopJob = guard(async () => {
    await api(`/api/forge/${state.draft.id}/stop`, { method: 'POST' })
    apply(await api(`/api/forge/${state.draft.id}`))
  })
  const startWrite = guard(async (restart = false) => {
    const draft = state.draft
    if (draft.card?.writtenAt && !restart) return setStage('polish')
    if (restart && !confirm(t`按现在的方案从头再写一遍？已经写好的内容和你的修改都会被替换（头像保留）。`)) return
    state.open = new Set()
    try {
      apply(await api(`/api/forge/${draft.id}/write`, { method: 'POST', body: { restart } }))
    } catch (error) {
      await refreshOnMissingBricks(error, draft.id)
      throw error
    }
  })

  const rewrite = guard(async (target, note) => {
    const text = String(note ?? '').trim()
    if (!text) {
      toast(t`先写下想怎么改`)
      return
    }
    state.noteFor = null
    state.noteText = ''
    state.open.add(target)
    apply(await api(`/api/forge/${state.draft.id}/rewrite`, { method: 'POST', body: { target, note: text } }))
  })

  const saveEdit = guard(async (target, text) => {
    const body = target === 'description' ? { description: text } : target === 'notes' ? { creatorNotes: text } : /^开场白\d+$/.test(target) ? { greetings: state.draft.card.greetings.map((g, i) => (zh`开场白${i + 1}` === target ? text : g.text)) } : { entries: [{ name: target, content: text }] }
    const next = await api(`/api/forge/${state.draft.id}/card`, { method: 'PUT', body })
    state.editing = null
    state.editText = null
    apply(next)
  })

  const drawAvatar = guard(async description => {
    const picked = await pickDraw({ title: state.draft.card?.avatar ? t`换一张头像` : t`画头像`, note: t`按方案里的长相和上面的画面描述画。` })
    if (!picked) return
    apply(await api(`/api/forge/${state.draft.id}/avatar`, { method: 'POST', body: { description, ...picked.body } }))
  })

  const takeKeptAvatar = guard(async item => {
    if (state.draft.job) return
    apply(await api(`/api/forge/${state.draft.id}/history/${item.file}/use`, { method: 'POST' }))
  })

  const dropKeptAvatar = guard(async item => apply(await api(`/api/forge/${state.draft.id}/history/${item.file}`, { method: 'DELETE' })))

  const uploadAvatar = guard(async file => {
    if (!file) return
    const image = await new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result)
      reader.onerror = () => reject(new Error(t`读不了这张图片`))
      reader.readAsDataURL(file)
    })
    apply(await api(`/api/forge/${state.draft.id}/avatar`, { method: 'PUT', body: { image } }))
  })

  async function saveDraftCard() {
    if (state.saving) return null
    const draft = state.draft
    state.saving = true
    updateFoot()
    try {
      return await saveDraftCardNow(draft)
    } finally {
      state.saving = false
      updateFoot()
    }
  }

  /** Before saving a new story card, confirm how planned characters map to Actor Library / local roster / defaultCast. */
  async function confirmCastBeforeSave(draft) {
    if (draft.card?.savedCardId || !(draft.plan?.characters?.length)) return draft
    await refreshActors()
    const latest = state.draft?.id === draft.id ? state.draft : draft
    const panel = buildCastPlanPanel(latest)
    if (!panel) return latest
    const hasCreationBrick = (latest.options?.bricks ?? []).includes('creation')
    return await new Promise(resolve => {
      let settled = false
      const busyNote = el('span', { class: 'hint', hidden: true, text: t`正在保存人物设定…` })
      const cancelBtn = el('button', { type: 'button', class: 'btn ghost', text: t`取消保存` })
      const confirmBtn = el('button', { type: 'button', class: 'btn primary', text: t`确认人选并保存故事卡` })
      const dialog = el('dialog', { class: 'dialog forge-cast-dialog' }, [
        el('h2', { text: t`保存新故事 · 确认人物去向` }),
        el('p', { class: 'hint', text: t`保存后将把已确认的人物卡写入新对话默认阵容并在角色名册关联 actorId。人物库保存基础人设，本剧立绘、LoRA、音色与阶段关系留在故事中。` }),
        hasCreationBrick
          ? el('p', { class: 'hint', text: t`当前启用了「开局捏人问卷」：若将某位角色设为「主角 PC」，将改用该人物卡开局并自动取消问卷。` })
          : null,
        panel.node,
        el('div', { class: 'row forge-copy-actions', style: 'margin-top:12px;align-items:center' }, [busyNote, cancelBtn, confirmBtn]),
      ].filter(Boolean))
      const done = value => {
        if (settled) return
        settled = true
        dialog.close()
        dialog.remove()
        resolve(value)
      }
      cancelBtn.onclick = () => done(null)
      dialog.oncancel = event => {
        event.preventDefault()
        done(null)
      }
      confirmBtn.onclick = async () => {
        confirmBtn.disabled = true
        cancelBtn.disabled = true
        busyNote.hidden = false
        try {
          const res = await panel.commit()
          done(res?.draft ?? state.draft ?? latest)
        } catch {
          confirmBtn.disabled = false
          cancelBtn.disabled = false
          busyNote.hidden = true
        }
      }
      document.body.append(dialog)
      dialog.showModal()
    })
  }

  async function saveDraftCardNow(draft) {
    const readyDraft = await confirmCastBeforeSave(draft)
    if (!readyDraft) return null
    draft = readyDraft
    const avatar = draft.card.avatar ? await pngOf(`/api/forge/${draft.id}/avatar?t=${encodeURIComponent(draft.card.avatar.at)}`) : nameCard(draft.plan.name)
    let result
    try {
      result = await api(`/api/forge/${draft.id}/save`, { method: 'POST', body: { avatar, ask: true } })
    } catch (error) {
      await refreshOnMissingBricks(error, draft.id)
      throw error
    }
    // Edited since in 修改角色卡 or 检查这张卡 (say from 试玩体检 here): updating puts the draft back over that.
    if (result.changedElsewhere) {
      const picture = result.pictureChanged ? `\n\n${t`头像在别处换过：更新会换回向导里的头像，现在这张收进「旧图」，在「编辑故事」里还能换回来。`}` : ''
      if (!confirm(t`「${result.card.name}」保存之后在别处改过（比如「编辑故事」「检查故事」）。更新会用向导里的内容整张换掉，那些修改会没有。还要更新吗？` + picture)) return
      try {
        result = await api(`/api/forge/${draft.id}/save`, { method: 'POST', body: { avatar } })
      } catch (error) {
        await refreshOnMissingBricks(error, draft.id)
        throw error
      }
    }
    if (state.draft?.id !== draft.id) return null
    apply(result.draft)
    await onCardSaved?.(result.card.id)
    if (result.plotWriting) toast(t`剧本在后台写，写好后在「修改角色卡 → 剧本」里，开新对话时也能选。`, 8000)
    if (result.updated) toast(t`「${result.card.name}」已更新，原来的对话都还在。`)
    else toast(t`已保存为故事「${result.card.name}」，在左边的故事列表里。登场人物名册（长相、衣着）也一起建好了。`, 8000, { action: { text: t`写一个新故事`, run: () => goHome() } })
    return result.card.id
  }

  const saveCard = guard(saveDraftCard)

  async function cardForPlay() {
    const { card, options } = state.draft
    if (!card.savedCardId || (options.ruleSystem === COC7 && card.changedSinceSave)) return saveDraftCard()
    return card.savedCardId
  }

  const startChat = guard(async () => {
    const draftId = state.draft.id
    const cast = { actorIds: state.draft?.actorIds ?? [], playerActorId: state.draft?.playerActorId ?? '' }
    const id = await cardForPlay()
    if (!id || state.draft?.id !== draftId || !dialog.open) return
    dialog.close()
    await startChatWith?.(id, cast)
  })

  // 试玩体检 on the saved card, over this window: closing it comes back here.
  const startTrial = guard(async () => {
    const card = state.draft?.card
    if (!card?.savedCardId) return
    await openTrial?.(card.savedCardId, { changed: Boolean(card.changedSinceSave), forge: true })
  })

  // 做成视觉小说: a new chat with the card, in the mode, and its pictures drawn (the plan's places get backgrounds).
  const startVn = guard(async () => {
    const draftId = state.draft.id
    const cast = { actorIds: state.draft?.actorIds ?? [], playerActorId: state.draft?.playerActorId ?? '' }
    const id = await cardForPlay()
    if (!id || state.draft?.id !== draftId || !dialog.open) return
    const places = (state.draft.plan?.world?.places ?? []).map(place => place.name)
    dialog.close()
    await makeVisualNovel?.(id, places, cast)
  })

  /** 门面 → 备齐门面图: the card saved first (pictures are a saved card's), then its 立绘, 表情 and places drawn. */
  const preparePictures = guard(async ({ faces = true, scenes = true, forms = true, map = true, creation = true } = {}) => {
    const draftId = state.draft?.id
    if (!draftId) return
    const id = state.draft.card?.savedCardId || await saveDraftCard()
    if (!id || state.draft?.id !== draftId || !dialog.open) return
    const places = scenes ? (state.draft.plan?.world?.places ?? []).map(place => place.name) : []
    const extra = extraPictures(state.draft.plan)
    // 形态 are in the cast once saved (rosterOf): not ticked, they are left undrawn for now.
    await prepareArt(id, places, { faces, skipForms: !forms, map: map && extra.map ? { prompt: extra.map } : null, creation: creation ? extra.options : [] })
  })

  const setStage = guard(async stage => {
    if (!state.draft || stage === state.draft.stage || !STAGE_TEXT[stage]) return
    apply(await api(`/api/forge/${state.draft.id}`, { method: 'PUT', body: { stage } }))
  })

  const changeModel = guard(async () => {
    const value = view.model.value
    if (value === MANAGE_PROVIDERS || value === TOOL_PROMPTS) {
      renderModels(true)
      if (value === MANAGE_PROVIDERS) openProviders?.()
      else openToolPrompts?.('forge')
      return
    }
    if (!state.draft) {
      state.homeModel = value
      return
    }
    apply(await api(`/api/forge/${state.draft.id}`, { method: 'PUT', body: { model: value } }))
  })

  const openDraft = guard(async id => {
    state.shown = ''
    apply(await api(`/api/forge/${id}`))
  })

  const removeDraft = guard(async draft => {
    if (!confirm(t`删除草稿「${draft.title}」？聊过的内容和方案都会删掉。`)) return
    await api(`/api/forge/${draft.id}`, { method: 'DELETE' })
    await goHome()
  })

  const goHome = guard(async () => {
    clearTimeout(state.poll)
    state.draft = null
    state.shown = ''
    state.list = await api('/api/forge')
    render()
  })

  // ─── The chip outside the dialog: drafts being written in the background ───
  // Jobs run on the server whatever the page does. With the dialog closed, a chip in the corner
  // says what is being written and how far (polled every few seconds), then that it is done;
  // a click opens that draft.
  const chip = el('div', { class: 'forge-chip', hidden: true, role: 'status' })
  document.body.append(chip)
  const background = { timer: null, running: new Map(), done: null }

  async function watchBackground() {
    clearTimeout(background.timer)
    background.timer = null
    // With the dialog open the page itself shows the job: look again in a while, in case it is closed.
    if (dialog.open) {
      chip.hidden = true
      if (state.draft?.job) {
        background.running.set(state.draft.id, state.draft.title)
        background.timer = setTimeout(watchBackground, 3000)
      }
      return
    }
    const list = await api('/api/forge').catch(() => null)
    if (!list || dialog.open) return
    const running = list.filter(d => d.busy)
    // One that was running and is no longer: done, or stopped by an error.
    for (const [id, title] of background.running) {
      if (running.some(d => d.id === id)) continue
      const now = list.find(d => d.id === id)
      background.done = { id, title: now?.title ?? title, failed: Boolean(now?.error) }
    }
    background.running = new Map(running.map(d => [d.id, d.title]))
    drawChip(running)
    if (running.length) background.timer = setTimeout(watchBackground, 3000)
    else background.timer = null
  }

  function drawChip(running) {
    const open = id => {
      background.done = null
      chip.hidden = true
      openAt(id)
    }
    if (running.length) {
      const d = running[0]
      const p = d.progress
      const share = p ? Math.round((p.done / p.total) * 100) : null
      const step = d.job?.kind === 'write' ? p?.label || t`写卡` : d.job?.kind === 'plan' ? t`写方案` : d.job?.kind === 'discuss' ? t`向导在想` : t`进行中`
      chip.replaceChildren(
        el('button', { type: 'button', class: 'forge-chip-main', title: t`点开看进度`, onclick: () => open(d.id) }, [
          el('span', { class: 'dots' }),
          el('span', { class: 'forge-chip-text', text: t`正在创作「${d.title}」· ${step}${share !== null ? ` · ${share}%` : ''} · ${d.job ? elapsed(d.job.startedAt) : ''}${running.length > 1 ? t`（还有 ${running.length - 1} 张）` : ''}` }),
        ]),
        el('div', { class: `forge-progress${share === null ? ' unknown' : ' running'}` }, el('i', share === null ? {} : { style: `width: ${share}%` })),
      )
      chip.className = 'forge-chip'
      chip.hidden = false
      return
    }
    if (background.done) {
      const { id, title, failed } = background.done
      chip.replaceChildren(
        el('button', { type: 'button', class: 'forge-chip-main', onclick: () => open(id) }, [el('span', { class: 'forge-chip-text', text: failed ? t`「${title}」写到一半停下了，点开看看` : t`「${title}」这一步完成了，点开看看` })]),
        el('button', { type: 'button', class: 'forge-chip-close', 'aria-label': t`关掉`, text: '×', onclick: () => { background.done = null; chip.hidden = true } }),
      )
      chip.className = `forge-chip ${failed ? 'failed' : 'done'}`
      chip.hidden = false
      return
    }
    chip.hidden = true
  }

  // Closed while something is being written: it goes on on the server, and the chip follows it.
  dialog.addEventListener('close', () => {
    state.originalPage?.dispose()
    state.originalPage = null
    clearTimeout(state.poll)
    watchBackground()
    onClosed?.()
  })
  // Esc while editing a sketch item only ends the edit (handled there).

  const forge = {
    /** @param id - a draft to open at once (the chip for a job running in the background). */
    async open(id = '') {
      clearTimeout(background.timer)
      chip.hidden = true
      if (!view.main) layout()
      await loadModels()
      const [persona, actorsRes] = await Promise.all([
        api('/api/persona').catch(() => null),
        api('/api/actors').catch(() => null),
      ])
      state.settingsName = /^(你|you)?$/i.test(String(persona?.name ?? '').trim()) ? '' : persona.name.trim()
      state.actors = Array.isArray(actorsRes?.actors) ? actorsRes.actors : []
      if (!dialog.open) dialog.showModal()
      if (id) await openDraft(id)
      else if (state.draft) {
        state.shown = ''
        await openDraft(state.draft.id)
      } else await goHome()
    },
    /** Look for drafts being written (the page has just loaded: a job may have gone on without it). */
    watch: () => watchBackground(),
  }
  const openAt = guard(id => forge.open(id))
  return forge
}
