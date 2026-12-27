// In-chat character extraction and saving: "保存本局主角" (PC) & "保存剧中人物" (NPCs).
// Strictly scopes previews to the selected chat and its active branch up to `nodeId`,
// keeps card defaultCast & chat actor bindings intact unless explicitly requested,
// enforces explicit namesake resolution (409 DUPLICATE_NAME), branch drift checks (409 BRANCH_CHANGED),
// and operationId idempotency across retries/double-submits.
import { randomBytes } from 'node:crypto'
import { isCoC, resourcesAt } from './coc7.mjs'
import { activePath, departedCharactersOnPath, pendingTransitionsOnPath, rebuildPrompt } from './chats.mjs'
import { withoutHidden } from './recap.mjs'
import { visibleStoryText } from './state.mjs'
import { DIRECT_CARD } from '../web/shared/basic.js'
import { rankNow, rulesOn, sheetOf, sheetOnPath } from '../web/shared/game/sheet.js'
import { msg } from './i18n.mjs'
import { httpError } from './store.mjs'

const newActorId = () => `actor_${randomBytes(6).toString('hex')}`

const GENERIC_PC_NAME_RE = /^(你|我|玩家|主角|无名氏|访客|调查员|user|player|you|me|protagonist|anon|anonymous)$/i
const SKIP_SPEAKER_RE = /^(旁白|系统|提示|时间|地点|状态|备注|说明|选项|场景|旁观者|环境|system|narrator|note|status|tip|gm|dm|kp|player|user|我|你|他|她|它|众人|大家)$/i
const INVENTORY_KEY_RE = /(背包|物品|道具|行囊|随身|装备|携带|物资|inventory|bag|items?|gear|equipment|backpack|belongings)/i
const NON_IDENTITY_KEY_RE = /^(\$meta|version|round|turn|turns|day|date|time|weather|location|scene|map|hp|mp|san|luck|life|energy|xp|exp|level|gold|money|coin|hp_?max|mp_?max|san_?max|extensible|true|false|null|undefined|none|nil|description|value|type|好感|好感度|出身|随身物品|当前|第几天|时段|世界|世界观|世界线|主角|关系|关系网|路线|已发生事件|主线|支线|剧情|设定|属性|技能|心情|情绪|信任|距离|事件|随机事件|时间|日期|天气|地点|场景|金币|金钱|背包|物品|行囊|装备|状态|血量|体力|生命|理智|幸运|回合|天数|性格|外貌|背景|开局设定|状态记录)$/i
const PROP_STOP_NAME_RE = /^(信筒|邮筒|信箱|木箱|铁箱|药箱|皮箱|工具箱|箱子|柜台|吧台|橱柜|抽屉|桌案|桌子|椅子|窗户|大门|木门|门锁|锁头|油灯|煤油灯|吊灯|台灯|烛台|灯盏|灯火|灯影|酒杯|茶杯|茶壶|酒瓶|药瓶|钥匙|怀表|指南针|地图|账本|账簿|笔记本|名册|名单|信件|信封|急信|密信|包裹|告示|传单|牌匾|招牌|石碑|碑文|线索|证据|道具|东西|物件|细节|材质|外观|特征|详情|描写|作用|来历|位置|表面|内容|编号)$/
const PROSE_STOP_NAME_RE = /^(那人|这人|某人|有人|无人|没人|来人|来者|对方|众人|大家|别人|旁人|少女|少年|男人|女人|男子|女子|青年|老人|老者|孩子|姑娘|先生|小姐|店主|老板|掌柜|伙计|侍者|客人|声音|一个|一位|一名|两人|二人|三人|他们|她们|我们|你们|自己|身影|脚步|雨声|风声|雨水|灯光|烛光|火光|夜色|夜雨|门外|窗外|屋内|室内|店内|店外|街头|码头|港口|事情|话题|话音|语声|笑声|一阵|一声|一只|一封|一份|一把|一杯|一盏|半句|几句|片刻|良久|许久|半晌|此时|此刻|这时|刚才|方才|随后|接着|然后|突然|忽然|原本|本来|已经|正在|似乎|好像|大概|或许|只是|不过|虽然|但是|可是|然而)$/
const CJK_VERB_PHRASE_RE = /(?:低声|轻声|大声|冷声|沉声|小声|笑着|冷笑|苦笑|皱眉|转身|点头|摇头|开口|叹气|抬眼|起身|推门|敲门|走进|走来|离开|赶去|说道|问道|答道|喊道|叫道)?(?:说道?|问道?|答道?|喊道?|叫道?|喃喃|呢喃|笑道|叹道|说了?|问了?|笑了?|走了?|来了?)$/
const CJK_SPEECH_TAIL_RE = /(?:说道|问道|答道|喊道|叫道|叹道|笑道|喃喃|呢喃|说|问|答)$/
const NON_PERSON_FILLER_NAME_RE = /(?:(?:一下|一点|一句|一声|一遍|一次|一眼|一步|一提|一顿|会儿|片刻|起见|而言|来说|来看|的话|为止|罢了|而已)$|^(?:再|重|先|另|顺便|还|得|需|须|应|请|别|勿)?(?:确认|核对|核实|检查|提醒|警告|补充|说明|总结|归纳|概括|注意|小心|留神|记住|切记))/
const CJK_COLON_ATTRIB_SUFFIX_RE = /^(.*?[\u4e00-\u9fa5·])(?:(?:低声|轻声|沉声|冷声|笑着|微笑|喃喃|冷冷|缓缓|开口)?(?:说道|问道|答道|喊道|叫道|叹道|笑道|说|问|答))$/
const CLAUSE_LEAD_TRIM_RE = /^(?:随[即后]|旋即|当即|继而|而后|立刻|立即|紧接着|只见|但见|原来|原本|本来|随后|接着|然后|此时|此刻|这时|刚才|方才|忽然|突然|很快|不久|门外|屋内|店里|店外|窗边|一旁|身旁|只听|却见|[向朝对给把被让由和与同带领请迎问叫唤喊听看望见])+/
const NON_DIALOGUE_COLON_RHS_RE = /^(?:边缘|表面|背面|正面|内侧|外侧|顶部|底部|材质|质地|颜色|色泽|花纹|纹路|刻字|刻痕|印记|裂纹|划痕|磨损|锈迹|做工|造型|外观|形状|大小|尺寸|重量|容量|功能|用途|效果|属性|作用|价格|价值|来源|来历|位置|状态|情况|内容|简介|描述|详情|特点|通体|长约|宽约|重约|铜制|铁制|木制|木质|石制|石质|银制|金制|布制|皮质|纸质|玻璃|金属|泛黄|斑驳|陈旧|生锈|破旧|微弱|昏暗|冰冷|粗糙|细腻|光滑|锋利|沉重|轻巧|目前|已经)(?:[，,、。.\s]|得|有|的|着|在|是|被)/
const PROP_ATTR_BODY_RE = /(?:磨得|磨损|生锈|斑驳|泛黄|裂纹|划痕|掉漆|积灰|散着|泛着|透着|通体|长约|宽约|重约|材质为|刻着|印着|雕着|镶着)/
const PROP_COMPOUND_SUFFIX_RE = /(?:哨|筒|箱|柜|桌|椅|窗|锁|杯|壶|瓶|钥|表|账|簿|信|札|函|券|票|牌|碑|环|链|钗|簪|佩|伞|盾|甲|靴|绳|索|鼓|药|散|丸|膏|粉|汤|粥|饭|饼)$/
const DIALOGUE_UTTERANCE_RE = /(?:[！？?!…]|[「『“"]|(?:^|[\s，,])(?:我|你|您|咱|咱们|大家|各位|喂|嘿|哎|嗯|哼|呵|哦|唉|好|对|是|不|别|快|请|先|慢|走|来|听|看)|\b(?:I|you|we|he|she|they|please|wait|look|listen|sorry|yes|no|well|hey|hi|hello)\b)/i
const COLON_LINE_RE = /^\s*(?:\*\*|__)?(?:【([^】]{1,18})】|([A-Za-z0-9\u4e00-\u9fa5·_-]{1,16}))(?:\*\*|__)?\s*[:：]\s*(.+)$/
const PERSON_STATE_KEY_RE = /^(?:身份|职业|定位|性格|外貌|好感|好感度|关系|说话风格|语气|口癖|态度|立场|role|summary|personality|appearance|disposition)$/i
// Match Han and CJK extensions on Node without ICU as well as on desktop.
const HAN_NAME = '[\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uF900-\\uFAFF\\u{20000}-\\u{2CEAF}·・]{2,4}?'
const ACTION_MODIFIERS = '(?:正在|随即|随后|旋即|当即|继而|而后|立刻|立即|紧接着|接着|然后|缓缓|快步|匆匆|轻轻|慢慢|突然|忽然|顺手|低头|抬头|转身|起身|已经|[正又也却便就先再只才]){0,2}'
const CARRIED_OBJECT = '(?:[带拿提拎抱捧挎]着[\\u4e00-\\u9fa5]{1,12}?)?'
const HANDLING_ACTION = '[把将][\\u4e00-\\u9fa5]{1,16}?(?:(?:递|交)(?:到|给|过|来|上)|拿起|放下)'
// Bare directional verbs such as 进来 also describe drafts, light and scenery.
const PERSON_ACTION = '(?:敲门|推门|开门|走(?:了)?进(?:来|屋)?|走来|走近|走上前|步入|踏入|现身|赶来|赶到|坐下|坐在|站定|站在|起身|站起|俯身|探身|抬头|低头|转头|回头|转身|伸手|抬手|摆手|挥手|招手|拱手|点了点头|点点头|点头|摇了摇头|摇摇头|摇头|皱眉|挑眉|微微笑|微笑着|轻笑|冷笑|苦笑|笑了笑|叹气|叹息|叹了口气|开口|说道|问道|答道|喊道|叫道|低声|轻声|沉声|小声|递过|递来|递给|递出|塞给|举起|掏出|摸出|端着|捧着|抱拳|接过|接住|翻身|望向|看向|望着)'
const NARRATED_PERSON_RE = new RegExp('^(' + HAN_NAME + ')' + ACTION_MODIFIERS + '(?:从[\\u4e00-\\u9fa5]{1,5}?)?' + CARRIED_OBJECT + '(?:' + PERSON_ACTION + '|' + HANDLING_ACTION + ')', 'u')
const LOCATIVE_PHRASE_RE = /^(?:从|在|沿|往|顺着)[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u{20000}-\u{2CEAF}]+(?:里|内|外|前|后|旁|上|下|边|中|口|头|处)$/u
const DIRECTIONAL_PHRASE_RE = /^(?:回|进|出|过|上|下|转|走|跑|赶|冲|飞|钻|退|追)(?:[进出上下回过了着])?[来去]$/

const CLAUSE_HEARSAY_OR_NEG_RE = /(?:听说|我听说|听闻|听人说|据说|相传|传闻|曾听说|还以为|原以为|以为|梦见|梦到|梦里|如果|要是|假如|假设|倘若|万一|莫非|难道|没有|还没|未曾|并未|并没有|不会|来不了|没来|还没来|没有出现|没出现|不会离开|哪儿也没去|哪也不去|不曾)/
const NON_PERSON_NAMED_PREFIX_RE = /(?:剑|刀|枪|杖|弓|鞭|戟|锤|扇|伞|玉|印|牌|信|书|卷|册|图|琴|笛|鼓|铃|镜|灯|炉|鼎|杯|盏|壶|瓶|盒|匣|箱|锁|钥|哨|车|船|舟|楼|阁|馆|店|铺|亭|庙|观|寺|庄|寨|谷|山|峰|池|水|城|镇|村|街|巷|阵|招|式|功|法|诀|丹|药|酒|茶|物|器|地|把|柄|口|艘|座|家|间|本|部|篇|枚|颗|件)[的是]?\s*$/
const PERSON_NAMED_CONTEXT_RE = /(?:那位|这位|此人|其人|来人|来客|少年|少女|男子|女子|青年|老者|老人|孩子|姑娘|先生|小姐|伙计|掌柜|信使|客人|朋友|同伴|师兄|师弟|师姐|师妹|护卫|侍女|管家|大夫|老板|老板娘|他|她)\s*$/
const NON_PERSON_NAMED_AFTER_RE = /^(?:的|之)?(?:剑|刀|枪|杖|弓|扇|伞|玉|印|牌|信|书|卷|册|图|琴|笛|鼓|铃|镜|灯|炉|鼎|杯|盏|壶|瓶|盒|匣|箱|锁|钥|哨|车|船|舟|楼|阁|馆|店|铺|药|丹|酒|茶|物|器|招|式|毒|草|花|处|地|山|水)/
const NAMED_INTRO_RE = /(自称|名叫|名为|唤作|叫作|叫做|这位是|人称)\s*[「“"]?([\u4e00-\u9fa5·]{2,6}|[A-Z][a-zA-Z·\s-]{1,20})[」”"]?(?=[，。！？、\s]|$)/g
const WEATHER_OR_AMBIENT_NAME_RE = /^(?:小雨|细雨|微风|晚风|清风|海雾|夜雨|朝露|初雪|冬雪|夏风|春雨|秋风|晨光|暮色|星光|月色|阳光|雨水|风声|雨声|暴雨|大雨|阵雨|雷雨|雾气|霜雪|晴天|阴天)$/

const QUOTED_SPEECH_RE = /「[^」]*」|『[^』]*』|“[^”]*”|"(?:\\.|[^"\\\r\n])*"/g
const QUOTED_NAME_RE = /^([\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u{20000}-\u{2CEAF}·・]{2,6}|[A-Z][a-zA-Z· -]{1,20})[。，,.！!]?$/u
const QUOTED_SELF_INTRO_RE = /^(?:我叫|我的名字是|在下)\s*([\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u{20000}-\u{2CEAF}·・]{2,6}|[A-Z][a-zA-Z· -]{1,20})(?=[，,。.!！；;]|$)/u
const SPEAKER_ATTRIBUTION = '[\\s，,]*(?:他|她|那人|这人|来人|来客|陌生人|年轻人|[男女]子|少年|少女|老者|(?:那|这)位[\\u4e00-\\u9fa5]{1,4}?)' + ACTION_MODIFIERS
const NAME_REPORT = '(?:(?:报|说出)(?:了|出|上)?(?:一?个)?(?:自己的)?(?:姓名|名字|名号|名|家门)|把(?:自己的)?(?:姓名|名字|名号)报(?:给(?:了)?[^，,。！？；]{1,12}|了|出|上)|自我介绍(?:道|说)?)'
const NAME_REPORT_RE = new RegExp('^' + SPEAKER_ATTRIBUTION + NAME_REPORT + '(?=[，,。！？；:：\\s]|$)')
const SPOKEN_ATTRIBUTION_RE = new RegExp('^' + SPEAKER_ATTRIBUTION + '(?:低声|轻声|小声|沉声)?(?:说道?|答道?|开口道?|道|说(?:了|出|完)(?:这|那)?[一二两三四五六几\\d]个?字)(?=[，,。！？；:：\\s]|$)')
const CONTINUED_NAME_REPORT_RE = new RegExp('^(?:算是|这才|这下|仿佛|似乎|像是|简单地|简短地|随后|接着|先|便|就|才|也|只)*' + NAME_REPORT + '(?=[，,。！？；:：\\s]|$|已经|就|便|也|算|给|了)')
const REFERENCED_SPOKEN_NAME_RE = /^(?:他|她|这人|那人|来人|来客|陌生人)[^，,“”「」『』"。！？；]{0,28}(?:这|那)(?:个)?(?:姓名|名字|名号)[^“”「」『』"。！？；]{0,45}[，,]\s*(?:说完|说罢|话音(?:刚)?落|话毕)/
const READ_OR_WRITTEN_QUOTE_RE = /(?:念出|念着|念道|朗读|读出|读到|复述|纸上|书里|本子上|信上|台词|写着|刻着|印着)[^，,。！？；“”「」『』"]{0,18}[:：]?\s*$/
const DEICTIC_PLACE_RE = /^(?:[这那此该某](?:一个|个|些|一片)?(?:地方|地点|地儿|地带|位置|场所|区域|处|里|边|头|儿)|[这那此该某](?:一)?[栋座家间所](?:楼房?|房间?|屋|馆|店|院|学校))$/
const NOMINAL_ACTION_TAIL_RE = /^(?:[进出上下回起过来去到了着]*的|声音?)/

function escapeRegExp(s) {
  return String(s ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function normalizeColonSpeaker(rawSpeaker) {
  const s = clip(rawSpeaker, 40)
  if (!s) return ''
  const m = s.match(CJK_COLON_ATTRIB_SUFFIX_RE)
  if (m && m[1] && m[1].length >= 2) {
    const suffix = s.slice(m[1].length)
    if (suffix.length >= 2 || suffix === '说' || suffix === '问' || suffix === '答') {
      return m[1]
    }
  }
  return s
}

function personClauses(text) {
  return text.split(/[\n。！？；]+/)
    .filter(sentence => !CLAUSE_HEARSAY_OR_NEG_RE.test(sentence))
    .flatMap(sentence => sentence.split(/[，,]+/))
    .map(clause => clause.trim())
    .filter(clause => clause && !CLAUSE_HEARSAY_OR_NEG_RE.test(clause))
}

function isNarratedPersonAction(subject, followingText) {
  // Check that the clause describes an action by its subject. Forms like
  // 进来的人 and 敲门声 refer to a relative clause or to a sound.
  return !DEICTIC_PLACE_RE.test(subject) && !NOMINAL_ACTION_TAIL_RE.test(followingText.trimStart())
}

function nameIntroductionAfterQuote(narration) {
  const directReport = narration.match(NAME_REPORT_RE)
  if (directReport) return directReport[0]

  const spoken = narration.match(SPOKEN_ATTRIBUTION_RE)
  if (!spoken) return REFERENCED_SPOKEN_NAME_RE.test(narration) ? narration : ''

  // The naming cue can follow some intervening narration in the same sentence.
  const continuation = narration.slice(spoken[0].length)
  if (continuation.split(/[，,]/).some(part => CONTINUED_NAME_REPORT_RE.test(part.trim()))) {
    return narration
  }
  return ''
}

function collectClausePersonExtracts(text, { allowSpokenNames = true } = {}) {
  const named = []
  const actions = []
  const normalized = String(text ?? '').replace(/\r\n/g, '\n')
  const clauses = personClauses(normalized)
  // Keep a spoken name intact, including its punctuation, until it can be
  // paired with the surrounding narration that attributes the introduction.
  const narration = personClauses(normalized.replace(QUOTED_SPEECH_RE, (quote, offset) => {
    const speech = quote.slice(1, -1).trim()
    const selfIntro = speech.match(QUOTED_SELF_INTRO_RE)
    const utterance = selfIntro || speech.match(QUOTED_NAME_RE)
    if (allowSpokenNames && utterance) {
      const before = normalized.slice(Math.max(0, offset - 60), offset).split(/[\n。！？；]/).at(-1)
      const after = normalized.slice(offset + quote.length, offset + quote.length + 140).trimStart().split(/[\n。！？；]/, 1)[0]
      const attribution = selfIntro ? '' : nameIntroductionAfterQuote(after)
      if ((selfIntro || attribution) && !CLAUSE_HEARSAY_OR_NEG_RE.test(before) && !READ_OR_WRITTEN_QUOTE_RE.test(before)) {
        named.push({ name: utterance[1], snippet: quote + (attribution ? ' ' + attribution : '') })
      }
    }
    return quote.replace(/[^\n]/g, ' ')
  }))

  for (const clause of clauses) {
    for (const nm of clause.matchAll(NAMED_INTRO_RE)) {
      const kw = nm[1]
      const cand = clip(nm[2], 32)
      if (!cand) continue
      const before = clause.slice(Math.max(0, nm.index - 12), nm.index)
      const after = clause.slice(nm.index + nm[0].length, nm.index + nm[0].length + 8)
      if (NON_PERSON_NAMED_PREFIX_RE.test(before) || NON_PERSON_NAMED_AFTER_RE.test(after)) continue
      if (kw === '名为' && !PERSON_NAMED_CONTEXT_RE.test(before)) continue
      named.push({ name: cand, snippet: clause })
    }
  }

  for (const clause of narration) {
    const lead = clause.replace(CLAUSE_LEAD_TRIM_RE, '')
    const subjectAction = lead.match(NARRATED_PERSON_RE)
    if (!subjectAction) continue
    const [action, name] = subjectAction
    if (DIRECTIONAL_PHRASE_RE.test(name) || LOCATIVE_PHRASE_RE.test(name)) continue
    if (action.endsWith('开门') && /(?:车站|车库|书店|商店|商场|图书馆|咖啡馆|餐厅|饭店|剧场|超市|银行)$/.test(name)) continue
    if (isNarratedPersonAction(name, lead.slice(action.length))) actions.push(name)
  }
  return { named, actions, clauses, narration }
}

function isAmbientWeatherMentionOnly(text, name) {
  const esc = escapeRegExp(name)
  const hitClauses = String(text ?? '')
    .replace(/\r\n/g, '\n')
    .split(/[\n。！？；，,]+/)
    .map(c => c.trim())
    .filter(c => c && hasVisibleTextMatch(c, name))
  if (!hitClauses.length) return false
  const ambientClauseRe = new RegExp(`(?:(?:下着?|飘着?|落着?|迎着?|冒着?|淋着?|一阵|一场|点点|绵绵|细细的?|窗外的?|夜里的?)\\s*${esc}|${esc}\\s*(?:淅沥|绵绵|停了|大了|小了|越下越|打在|敲打|飘落|停歇))`)
  return hitClauses.every(c => ambientClauseRe.test(c))
}

function isStaticColonDescription(speaker, spoken, { knownNames = null } = {}) {
  const s = clip(speaker, 40)
  const rhs = String(spoken ?? '').trim()
  if (!s || !rhs) return true
  const looksQuoted = /^[「『“"'‘（(]/.test(rhs)
  if (looksQuoted) return false
  if (NON_DIALOGUE_COLON_RHS_RE.test(rhs)) return true
  if (PROP_ATTR_BODY_RE.test(rhs) && !DIALOGUE_UTTERANCE_RE.test(rhs)) return true
  if (knownNames && knownNames.has(normName(s))) return false
  if (PROP_COMPOUND_SUFFIX_RE.test(s) && !DIALOGUE_UTTERANCE_RE.test(rhs)) return true
  return false
}

const clip = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const normName = v => String(v ?? '').trim().toLowerCase()

function turnLabelFor(path, index) {
  const node = path[index]
  if (!node || index === 0 || node.id === 'root') return msg`开场白`
  let userTurns = 0
  for (let i = 1; i <= index; i++) {
    if (path[i].role === 'user') userTurns++
  }
  const roleWord = node.role === 'user' ? msg`玩家` : msg`AI`
  return userTurns > 0 ? msg`第 ${userTurns} 轮 · ${roleWord}` : roleWord
}

function actorSummary(actor) {
  if (!actor) return null
  return {
    id: actor.id,
    kind: actor.kind === 'pc' ? 'pc' : 'npc',
    name: actor.name,
    aliases: actor.aliases ?? [],
    summary: actor.summary ?? '',
    group: actor.group ?? '',
    personality: actor.personality ?? '',
    appearance: actor.appearance ?? '',
    background: actor.background ?? '',
    speechStyle: actor.speechStyle ?? '',
    chronicleCount: Array.isArray(actor.chronicle) ? actor.chronicle.length : 0,
  }
}

export function sliceChatBranch(chat, nodeId = null) {
  const active = withoutHidden(activePath(chat))
  const tip = active.at(-1) ?? chat.nodes?.root
  const activeIds = new Set(active.map(n => n.id))
  if (!nodeId || nodeId === tip?.id) {
    return { active, path: active, tip, sourceNode: tip, activeIds }
  }
  if (!chat.nodes?.[nodeId]) throw httpError(404, msg`节点不存在`)
  if (!activeIds.has(nodeId)) {
    throw httpError(409, msg`所选消息不在当前活跃分支上，请切换到该分支后再提取`, { code: 'NOT_IN_ACTIVE_BRANCH' })
  }
  const sliced = active.slice(0, active.findIndex(n => n.id === nodeId) + 1)
  return { active, path: sliced, tip, sourceNode: sliced.at(-1), activeIds }
}

function stateAtPath(chat, path) {
  const rootState = chat?.nodes?.root?.state && typeof chat.nodes.root.state === 'object' ? chat.nodes.root.state : {}
  const latestNodeWithState = [...path].reverse().find(n => n?.state && typeof n.state === 'object' && Object.keys(n.state).length > 0)
  const nodeState = latestNodeWithState?.state ?? {}
  // Root initializes defaults while later reply snapshots carry current state.
  return Object.keys(nodeState).length ? { ...rootState, ...nodeState } : { ...rootState }
}

function formatStateItems(rawVal) {
  const items = []
  const seen = new Set()
  const push = label => {
    const clean = clip(label, 80)
    if (!clean || seen.has(clean)) return
    seen.add(clean)
    items.push(clean)
  }
  if (Array.isArray(rawVal)) {
    for (const entry of rawVal) {
      if (typeof entry === 'string') push(entry)
      else if (entry && typeof entry === 'object') {
        const n = clip(entry.name ?? entry.title ?? entry.item ?? '', 50)
        if (!n) continue
        const qty = Number(entry.count ?? entry.qty ?? entry.quantity ?? entry.amount ?? 1)
        push(Number.isFinite(qty) && qty > 1 ? `${n} × ${qty}` : n)
      }
    }
    return items
  }
  if (rawVal && typeof rawVal === 'object') {
    for (const [k, v] of Object.entries(rawVal)) {
      if (k === '$meta' || !k.trim()) continue
      if (typeof v === 'number') {
        if (v > 0) push(v > 1 ? `${k} × ${v}` : k)
      } else if (typeof v === 'boolean') {
        if (v) push(k)
      } else if (typeof v === 'string') {
        const s = v.trim()
        if (s && s !== '0' && s.toLowerCase() !== 'false') push(s === '1' || s.toLowerCase() === 'true' ? k : `${k}：${s}`)
      } else if (v && typeof v === 'object') {
        const n = clip(v.name || k, 50)
        const qty = Number(v.count ?? v.qty ?? v.quantity ?? v.amount ?? 1)
        const note = clip(v.effect ?? v.desc ?? v.description ?? '', 40)
        let label = Number.isFinite(qty) && qty > 1 ? `${n} × ${qty}` : n
        if (note) label = `${label}（${note}）`
        push(label)
      }
    }
  }
  return items
}

function extractInventoryAndProfileFromState(state) {
  const items = []
  const identityLines = []
  const seenItems = new Set()
  const addItem = label => {
    const clean = clip(label, 80)
    if (!clean || seenItems.has(clean)) return
    seenItems.add(clean)
    items.push(clean)
  }
  if (!state || typeof state !== 'object') return { items, identityLines }
  for (const [k, v] of Object.entries(state)) {
    if (!k || k === '$meta') continue
    if (INVENTORY_KEY_RE.test(k)) {
      for (const item of formatStateItems(v)) addItem(item)
      continue
    }
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const [subK, subV] of Object.entries(v)) {
        if (subK === '$meta') continue
        if (INVENTORY_KEY_RE.test(subK)) {
          for (const item of formatStateItems(subV)) addItem(item)
        } else if (!NON_IDENTITY_KEY_RE.test(subK) && (typeof subV === 'string' || typeof subV === 'number')) {
          const sv = String(subV).trim()
          if (sv && sv.length <= 160) identityLines.push(`${subK}：${sv}`)
        }
      }
    } else if (!NON_IDENTITY_KEY_RE.test(k) && (typeof v === 'string' || typeof v === 'number')) {
      const sv = String(v).trim()
      if (sv && sv.length <= 160) identityLines.push(`${k}：${sv}`)
    }
  }
  return { items: items.slice(0, 40), identityLines: identityLines.slice(0, 16) }
}

function creationDetails(chat, card) {
  const answers = chat?.creation?.answers
  if (!answers || typeof answers !== 'object') return { lines: [], items: [], suggestedName: '' }
  const questions = Array.isArray(chat?.creation?.questions) && chat.creation.questions.length
    ? chat.creation.questions
    : (Array.isArray(card?.creation?.questions) ? card.creation.questions : [])
  const qById = new Map(questions.map(q => [q.id, q]))
  const lines = []
  const items = []
  let suggestedName = ''
  for (const [qId, rawAns] of Object.entries(answers)) {
    const q = qById.get(qId)
    const label = clip(q?.title || q?.label || q?.prompt || qId, 40)
    let displayVal = ''
    if (rawAns && typeof rawAns === 'object' && !Array.isArray(rawAns)) {
      displayVal = Object.entries(rawAns).map(([k, v]) => `${k}:${v}`).join('、')
    } else if (Array.isArray(rawAns)) {
      displayVal = rawAns.map(x => String(x ?? '').trim()).filter(Boolean).join('、')
    } else {
      displayVal = String(rawAns ?? '').trim()
    }
    if (!displayVal) continue
    lines.push(`${label}：${displayVal}`)
    if (q?.target === 'inventory') {
      items.push(displayVal)
    }
    if (!suggestedName && /^(姓名|名字|角色名|代号|称呼|name)$/i.test(label) && !GENERIC_PC_NAME_RE.test(displayVal)) {
      suggestedName = clip(displayVal, 40)
    }
  }
  return { lines, items, suggestedName }
}

function buildCompatibleSheet({ chat, card, rulebook, path, stateItems, creationItems }) {
  const hasCoc7 = isCoC(chat)
  const hasNative = !hasCoc7 && Boolean(rulebook && rulesOn(rulebook))
  const seenBase = new Set(stateItems.map(s => s.split(/[（×：]/)[0].trim().toLowerCase()))
  const combinedItems = [...stateItems]
  for (const ci of creationItems) {
    const base = String(ci ?? '').split(/[（×：]/)[0].trim().toLowerCase()
    if (base && !seenBase.has(base)) {
      seenBase.add(base)
      combinedItems.push(ci)
    }
  }
  const clippedItems = combinedItems.slice(0, 40)

  if (hasCoc7) {
    const cocNode = [...path].reverse().find(n => n?.cocState) ?? path.at(-1)
    const res = resourcesAt(chat, cocNode)
    const inv = chat.coc7?.investigator ?? {}
    const attrs = inv.attributes ?? {}
    return {
      compatibleRuleSystem: 'coc7',
      sheets: {
        coc7: {
          profile: chat.coc7?.profile || 'investigator',
          attributes: {
            str: Number(attrs.str) || 50,
            con: Number(attrs.con) || 50,
            dex: Number(attrs.dex) || 50,
            app: Number(attrs.app) || 50,
            pow: Number(attrs.pow) || 50,
            int: Number(attrs.int) || 50,
            siz: Number(attrs.siz) || 50,
            edu: Number(attrs.edu) || 50,
          },
          hp: Number(res.hp ?? 10),
          mp: Number(res.mp ?? 10),
          san: Number(res.san ?? 50),
          luck: Number(res.luck ?? 55),
          skills: { ...(inv.skills ?? {}) },
          items: clippedItems,
          notes: clip(inv.background || inv.notes || '', 500),
        },
      },
    }
  }

  if (hasNative) {
    const state = stateAtPath(chat, path)
    const native = sheetOf(rulebook, sheetOnPath(path), state)
    const attrLabels = { body: rulebook.words?.body || '体魄', grace: rulebook.words?.grace || '灵巧', mind: rulebook.words?.mind || '心智', charm: rulebook.words?.charm || '魅力' }
    const attrText = native?.attributes
      ? Object.entries(native.attributes).map(([k, v]) => `${attrLabels[k] || k} ${v}`).join(' · ')
      : ''
    const nativeThings = (native?.things ?? [])
      .map(t => t?.name ? (Number(t.count) > 1 ? `${t.name} × ${t.count}` : t.name) : '')
      .filter(Boolean)
    const equipment = (native?.things ?? [])
      .filter(t => t?.kind === 'gear' || t?.kind === 'weapon' || t?.kind === 'armor' || t?.equipped)
      .map(t => t.name)
      .filter(Boolean)
    const seenNative = new Set(nativeThings.map(s => s.split(/[（×：]/)[0].trim().toLowerCase()))
    const items = [...nativeThings]
    for (const ci of clippedItems) {
      const base = ci.split(/[（×：]/)[0].trim().toLowerCase()
      if (base && !seenNative.has(base)) {
        seenNative.add(base)
        items.push(ci)
      }
    }
    return {
      compatibleRuleSystem: 'native',
      sheets: {
        native: {
          rank: rankNow(native, rulebook) || '',
          attributes: clip(attrText, 400),
          skills: (native?.skills ?? []).map(s => typeof s === 'string' ? s : (s?.name || '')).filter(Boolean).slice(0, 40),
          equipment: [...new Set(equipment)].slice(0, 40),
          items: items.slice(0, 40),
          statuses: (native?.conditions ?? []).map(c => c?.name || (typeof c === 'string' ? c : '')).filter(Boolean).slice(0, 20),
        },
      },
    }
  }

  return { compatibleRuleSystem: 'story', sheets: {} }
}

function tryParseJsonObject(raw) {
  const text = String(raw ?? '').trim()
  if (!text) return null
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const body = fence ? fence[1].trim() : text
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start === -1 || end <= start) return null
  try {
    return JSON.parse(body.slice(start, end + 1))
  } catch {
    return null
  }
}

function tryParseJsonArray(raw) {
  const obj = tryParseJsonObject(raw)
  if (obj && Array.isArray(obj.candidates)) return obj.candidates
  if (obj && Array.isArray(obj.npcs)) return obj.npcs
  const text = String(raw ?? '').trim()
  const start = text.indexOf('[')
  const end = text.lastIndexOf(']')
  if (start === -1 || end <= start) return null
  try {
    const arr = JSON.parse(text.slice(start, end + 1))
    return Array.isArray(arr) ? arr : null
  } catch {
    return null
  }
}

function branchTranscript(path, { playerName, charName, maxNodes = 28, maxCharsPerNode = 400 } = {}) {
  const slice = path.slice(-maxNodes)
  return slice.map((n, idx) => {
    const absIdx = path.length - slice.length + idx
    const who = n.role === 'user' ? (playerName || '玩家') : (charName || '故事')
    const txt = visibleStoryText(n.text ?? '').replace(/\r\n/g, '\n').trim().slice(0, maxCharsPerNode)
    return `[node:${n.id} | ${turnLabelFor(path, absIdx)} | ${who}]\n${txt}`
  }).join('\n\n')
}

export async function previewSavePc({ store, rulebooks, engine, chatId, nodeId = null } = {}) {
  const chat = await store.getChat(chatId)
  const { active, path, tip, sourceNode } = sliceChatBranch(chat, nodeId)
  const [card, allActors, personas] = await Promise.all([
    chat.cardId !== DIRECT_CARD ? store.getCard(chat.cardId).catch(() => null) : Promise.resolve(null),
    store.actors.list(),
    store.getPersonas().catch(() => null),
  ])
  const boundActor = chat.playerActorId ? allActors.find(a => a.id === chat.playerActorId) ?? null : null
  const rulebook = chat.cardId !== DIRECT_CARD ? await rulebooks.read(chat.cardId).catch(() => null) : null

  const state = stateAtPath(chat, path)
  const { items: stateItems, identityLines } = extractInventoryAndProfileFromState(state)
  const creation = creationDetails(chat, card)
  const { compatibleRuleSystem, sheets } = buildCompatibleSheet({
    chat,
    card,
    rulebook,
    path,
    stateItems,
    creationItems: creation.items,
  })

  const rawPlayerName = clip(
    (isCoC(chat) ? chat.coc7?.investigator?.name : '')
      || boundActor?.name
      || chat.names?.user
      || '',
    60,
  )
  const isGenericName = !boundActor && (!rawPlayerName || GENERIC_PC_NAME_RE.test(rawPlayerName))
  const personasList = personas?.items ?? []
  const chatPersona = chat.personaId ? personasList.find(p => p.id === chat.personaId) : null
  const storyDefaultIdentity = clip(
    boundActor?.summary
      || (chatPersona && chatPersona.name === rawPlayerName ? chatPersona.description : '')
      || card?.userName
      || '',
    400,
  )

  const transcript = branchTranscript(path, { playerName: rawPlayerName || '你', charName: card?.name || chat.names?.char })
  let ai = null
  if (engine?.askHelper && (transcript.trim() || creation.lines.length || identityLines.length)) {
    try {
      const reply = await engine.askHelper(chat, {
        system: [
          '你是角色卡整理助手。根据对话当前分支中的玩家表现、开局问卷、人物状态与故事开局身份，为本局主角整理一份可存入人物库的主角卡预览。',
          '只输出合法 JSON（不要 markdown 代码块）：',
          '{"name":"主角名称(若只有代称或无法确定可留空)","summary":"一句话简介(<=120字)","personality":"性格特征","appearance":"外貌与穿搭","background":"身份背景与来历","speechStyle":"说话风格","chronicleSummary":"本局主角经历摘要(40-120字)","chronicleChanges":"关键获得/状态变化(<=120字)","keywords":["关键词1","关键词2"]}',
          '注意：只依据提供的当前分支文本与状态，禁止编造未发生的情节。未知字段留空字符串。',
        ].join('\n'),
        messages: [{
          role: 'user',
          content: [
            `故事：${card?.name || chat.title || '未命名故事'}`,
            `当前玩家名：${rawPlayerName || '（未命名）'}`,
            storyDefaultIdentity ? `开局身份线索：${storyDefaultIdentity}` : '',
            creation.lines.length ? `开局问卷答案：\n${creation.lines.join('\n')}` : '',
            identityLines.length ? `当前状态变量：\n${identityLines.join('\n')}` : '',
            stateItems.length ? `当前物品：${stateItems.join('、')}` : '',
            transcript ? `当前分支剧情：\n${transcript}` : '',
          ].filter(Boolean).join('\n\n'),
        }],
      })
      ai = tryParseJsonObject(reply)
    } catch {
      ai = null
    }
  }

  const aiName = clip(ai?.name, 60)
  const resolvedConcreteName = !isGenericName
    ? rawPlayerName
    : (creation.suggestedName || (aiName && !GENERIC_PC_NAME_RE.test(aiName) ? aiName : ''))

  const bgParts = [
    clip(ai?.background, 1200),
    !ai?.background && storyDefaultIdentity ? storyDefaultIdentity : '',
    creation.lines.length ? `开局设定：${creation.lines.join('；')}` : '',
    identityLines.length ? `状态记录：${identityLines.join('；')}` : '',
  ].filter(Boolean)

  const recentSnippet = [...path]
    .reverse()
    .map(n => visibleStoryText(n.text ?? '').replace(/\s+/g, ' ').trim())
    .find(Boolean)
    ?.slice(0, 90) || ''

  const nameToCheck = resolvedConcreteName || rawPlayerName
  const matches = nameToCheck && !GENERIC_PC_NAME_RE.test(nameToCheck)
    ? allActors
        .filter(a => (!boundActor || a.id !== boundActor.id) && normName(a.name) === normName(nameToCheck))
        .map(actorSummary)
    : []

  const existingSummaries = allActors
    .filter(a => !boundActor || a.id !== boundActor.id)
    .map(a => ({ id: a.id, kind: a.kind, name: a.name, summary: a.summary ?? '', group: a.group ?? '' }))

  const branchChoices = active.map((n, idx) => ({
    id: n.id,
    role: n.role,
    label: turnLabelFor(active, idx),
    preview: visibleStoryText(n.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 70),
  }))

  return {
    operationId: `pc_${randomBytes(6).toString('hex')}`,
    chatId: chat.id,
    chatTitle: chat.title || card?.name || '',
    cardId: chat.cardId,
    cardName: card?.name || '',
    branchTipId: tip.id,
    sourceNodeId: sourceNode.id,
    turnLabel: turnLabelFor(path, path.length - 1),
    rawPlayerName,
    needsNamePrompt: isGenericName,
    compatibleRuleSystem,
    boundActor: actorSummary(boundActor),
    defaultMode: boundActor ? 'update' : 'create',
    nameMatches: matches,
    existingActors: existingSummaries,
    branchChoices,
    sourceEvidence: {
      storyIdentity: storyDefaultIdentity,
      creationLines: creation.lines,
      stateIdentityLines: identityLines,
      stateItems,
      compatibleRuleSystem,
    },
    candidate: {
      name: resolvedConcreteName,
      aliases: boundActor?.aliases ?? [],
      group: boundActor?.group ?? '',
      summary: clip(ai?.summary, 240) || clip(boundActor?.summary, 240) || clip(creation.lines[0] || identityLines[0] || storyDefaultIdentity, 160),
      personality: clip(ai?.personality, 2000) || clip(boundActor?.personality, 2000),
      appearance: clip(ai?.appearance, 1500) || clip(boundActor?.appearance, 1500),
      background: clip(bgParts.join('\n'), 3000) || clip(boundActor?.background, 3000),
      speechStyle: clip(ai?.speechStyle, 800) || clip(boundActor?.speechStyle, 800),
      sheets,
      chronicle: {
        storyTitle: clip(chat.title || card?.name || '', 80),
        summary: clip(ai?.chronicleSummary, 600) || (recentSnippet ? `在「${chat.title || card?.name || '本局'}」中行动：${recentSnippet}` : `参与故事「${chat.title || card?.name || '本局'}」`),
        changes: clip(ai?.chronicleChanges, 300) || (stateItems.length ? `持有物品：${stateItems.slice(0, 6).join('、')}` : ''),
        keywords: Array.isArray(ai?.keywords) ? ai.keywords.map(k => clip(k, 24)).filter(Boolean).slice(0, 6) : [],
        importance: 2,
        pinned: false,
      },
    },
  }
}

export async function applySavePc({ store, rulebooks, chatId, body } = {}) {
  const operationId = clip(body?.operationId, 80)
  if (!operationId) throw httpError(400, msg`缺少操作标识 operationId`)

  const chat = await store.getChat(chatId)
  const prior = chat.castSaveLedger?.[operationId]
  if (prior?.kind === 'pc' && prior.result) {
    const stillThere = prior.result.actor?.id ? await store.actors.get(prior.result.actor.id).catch(() => null) : null
    return {
      ...prior.result,
      actor: stillThere ?? prior.result.actor,
      duplicate: true,
      reused: true,
    }
  }

  const active = withoutHidden(activePath(chat))
  const tip = active.at(-1) ?? chat.nodes?.root
  const activeIds = new Set(active.map(n => n.id))
  const initialPcId = chat.playerActorId || ''
  const sourceNodeId = clip(body?.sourceNodeId, 80) || tip?.id
  const expectedTipId = clip(body?.expectedTipId, 80)
  if (sourceNodeId && !activeIds.has(sourceNodeId)) {
    throw httpError(409, msg`当前对话分支已变更，请刷新预览后重试`, { code: 'BRANCH_CHANGED' })
  }
  if (expectedTipId && tip?.id !== expectedTipId) {
    throw httpError(409, msg`当前对话进度或分支已变更，请刷新预览后重试`, { code: 'BRANCH_CHANGED' })
  }

  const profile = body?.profile && typeof body.profile === 'object' ? body.profile : {}
  const name = clip(profile.name, 60)
  if (!name) throw httpError(400, msg`人物名称不能为空`)
  if (GENERIC_PC_NAME_RE.test(name) && body?.allowGenericName !== true) {
    throw httpError(400, msg`请为人物卡填写一个具体的名字（不要使用「${name}」等通用代称）`)
  }

  const rulebook = chat.cardId !== DIRECT_CARD ? await rulebooks.read(chat.cardId).catch(() => null) : null
  const compatSystem = isCoC(chat) ? 'coc7' : (rulebook && rulesOn(rulebook) ? 'native' : 'story')
  const requestedSheets = body?.copySheet && body?.sheets && typeof body.sheets === 'object' ? body.sheets : {}
  const allowedSheets = {}
  if (compatSystem === 'coc7' && requestedSheets.coc7) allowedSheets.coc7 = requestedSheets.coc7
  if (compatSystem === 'native' && requestedSheets.native) allowedSheets.native = requestedSheets.native

  const addChronicle = body?.addChronicle !== false
  const rawChronicle = body?.chronicle && typeof body.chronicle === 'object' ? body.chronicle : null
  const chronicleEntry = addChronicle && rawChronicle && clip(rawChronicle.summary, 1200)
    ? {
        storyTitle: clip(rawChronicle.storyTitle || chat.title || '', 80),
        summary: clip(rawChronicle.summary, 1200),
        changes: clip(rawChronicle.changes, 400),
        keywords: Array.isArray(rawChronicle.keywords) ? rawChronicle.keywords.map(k => clip(k, 24)).filter(Boolean).slice(0, 6) : [],
        importance: Math.max(1, Math.min(3, Math.round(Number(rawChronicle.importance) || 2))),
        pinned: Boolean(rawChronicle.pinned),
      }
    : null

  const mode = body?.mode === 'update' || body?.mode === 'link' ? body.mode : 'create'
  const allActors = await store.actors.list()
  let actorOp

  if (mode === 'update' || mode === 'link') {
    const targetId = clip(body?.targetActorId || (mode === 'update' ? chat.playerActorId : ''), 80)
    if (!targetId) throw httpError(400, msg`请选择要更新的目标人物卡`)
    const existing = await store.actors.get(targetId)
    actorOp = {
      actorId: existing.id,
      resolution: mode,
      name,
      updateProfile: body?.updateProfile !== false,
      overwriteFields: Boolean(body?.overwriteFields),
      profile,
      copySheet: Boolean(body?.copySheet),
      allowedSheets,
      chronicleEntry,
    }
  } else {
    const matches = allActors.filter(a => normName(a.name) === normName(name))
    if (matches.length && body?.confirmDuplicate !== true) {
      throw httpError(
        409,
        msg`人物库中已存在同名人物「${name}」，请确认关联已有或选择另建同名卡`,
        { code: 'DUPLICATE_NAME', matches: matches.map(actorSummary) },
      )
    }
    const actorId = newActorId()
    actorOp = {
      actorId,
      resolution: 'create',
      name,
      confirmDuplicate: body?.confirmDuplicate === true,
      chronicleEntry,
      createInput: {
        kind: 'pc',
        name,
        aliases: Array.isArray(profile.aliases) ? profile.aliases : [],
        group: clip(profile.group, 40),
        summary: clip(profile.summary, 240),
        personality: clip(profile.personality, 3000),
        appearance: clip(profile.appearance, 2000),
        background: clip(profile.background, 4000),
        speechStyle: clip(profile.speechStyle, 1000),
        sheets: allowedSheets,
      },
    }
  }

  return store.commitCastSaveBatch({
    kind: 'pc',
    operationId,
    chatId,
    actorOps: [actorOp],
    prepareChat: nextChat => rebuildPrompt(store, nextChat),
    syncActorResult: (result, actorId, written) => {
      if (result.actor?.id === actorId) result.actor = written
    },
    buildChatUpdate: ({ latestChat, opOutputs, commitToken }) => {
      const savedActor = opOutputs[0]
      const nextChat = structuredClone(latestChat)
      const latestActive = withoutHidden(activePath(nextChat))
      const latestTip = latestActive.at(-1) ?? nextChat.nodes?.root
      const latestActiveIds = new Set(latestActive.map(n => n.id))
      const tipStillOnPath = !expectedTipId || latestActiveIds.has(expectedTipId)
      const sourceStillOnPath = !sourceNodeId || latestActiveIds.has(sourceNodeId)
      const branchChanged = !(tipStillOnPath && sourceStillOnPath)
      const pcChangedElsewhere = Boolean((nextChat.playerActorId || '') !== initialPcId && nextChat.playerActorId !== savedActor.id)

      const result = {
        ok: true,
        mode,
        actor: savedActor,
        boundToChat: body?.bindToChat === true,
        chronicleAdded: Boolean(chronicleEntry),
        sourceChatId: chat.id,
        sourceNodeId: sourceNodeId || tip?.id || 'root',
      }

      let castChanged = false
      if (body?.bindToChat === true && savedActor.id) {
        if (branchChanged || pcChangedElsewhere) {
          result.boundToChat = false
          result.bindingConflict = branchChanged ? 'BRANCH_CHANGED' : 'CAST_CHANGED'
          result.bindingConflictMessage = branchChanged
            ? msg`对话已切换到其他分支，主角卡已存入人物库但未自动绑定到新分支`
            : msg`保存期间本局主角已被更换，已保留您的新选择；当前主角卡已存入人物库`
        } else {
          if (nextChat.playerActorId !== savedActor.id) {
            nextChat.playerActorId = savedActor.id
            castChanged = true
          }
          const filteredNpcs = (nextChat.actorIds ?? []).filter(id => id && id !== savedActor.id)
          if (filteredNpcs.length !== (nextChat.actorIds ?? []).length) {
            nextChat.actorIds = filteredNpcs
            castChanged = true
          }
        }
      }

      nextChat.castSaveLedger ??= {}
      nextChat.castSaveLedger[operationId] = {
        kind: 'pc',
        at: new Date().toISOString(),
        sourceNodeId: result.sourceNodeId,
        activeTipId: latestTip?.id || tip?.id || 'root',
        actorId: savedActor.id,
        commitToken,
        result,
      }
      return { nextChat, castChanged, result }
    },
  })
}

function hasVisibleTextMatch(haystack, needle) {
  const cleanNeedle = String(needle ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
  if (!cleanNeedle) return false
  const cleanHaystack = String(haystack ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
  return Boolean(cleanHaystack && cleanHaystack.includes(cleanNeedle))
}

function isValidCharacterName(name, excludedNorms = null) {
  const clean = clip(name, 40)
  if (!clean) return false
  if (
    SKIP_SPEAKER_RE.test(clean)
    || NON_IDENTITY_KEY_RE.test(clean)
    || INVENTORY_KEY_RE.test(clean)
    || PROP_STOP_NAME_RE.test(clean)
    || PROSE_STOP_NAME_RE.test(clean)
  ) return false
  if (/^\d+$/.test(clean) || /^[$_.#@{}\[\]<>:：]+$/.test(clean) || /[:：{}[\]<>，。！？、；"“”'’（）()\n]/.test(clean)) return false
  if (/[\u4e00-\u9fa5]/.test(clean)) {
    if (/\s/.test(clean) || /^[我你他她它]/.test(clean)) return false
    if (clean.length >= 4 && CJK_VERB_PHRASE_RE.test(clean)) return false
    if (clean.length >= 3 && CJK_SPEECH_TAIL_RE.test(clean)) return false
    if (NON_PERSON_FILLER_NAME_RE.test(clean)) return false
    if (clean.length >= 4 && !/[·・]/.test(clean) && /[了着过的地得向在把被对给从往]/.test(clean)) return false
  }
  if (clean.length >= 4 && /和|与|及/.test(clean) && !/[·・]/.test(clean)) return false
  const key = normName(clean)
  if (!key || (excludedNorms && excludedNorms.has(key))) return false
  return true
}

function hasPositivePersonEvidenceInNode(node, name, { knownNames = null } = {}) {
  const clean = clip(name, 40)
  if (!clean) return false
  const text = visibleStoryText(node?.text ?? '')
  if (!hasVisibleTextMatch(text, clean)) return false

  const nameNorm = normName(clean)
  const lines = text.replace(/\r\n/g, '\n').split('\n').map(l => l.trim()).filter(Boolean)
  let sawMatchingColonLine = false
  let sawStaticColonOnly = true
  for (const line of lines) {
    const m = line.match(COLON_LINE_RE)
    if (!m) {
      if (hasVisibleTextMatch(line, clean)) sawStaticColonOnly = false
      continue
    }
    const rawSpeaker = (m[1] || m[2] || '').trim()
    const speaker = normalizeColonSpeaker(rawSpeaker)
    if (normName(speaker) === nameNorm) {
      sawMatchingColonLine = true
      if (!isStaticColonDescription(speaker, m[3], { knownNames })) return true
    } else if (hasVisibleTextMatch(line, clean)) {
      sawStaticColonOnly = false
    }
  }
  if (sawMatchingColonLine && sawStaticColonOnly) return false

  if (knownNames && knownNames.has(nameNorm)) {
    if (!WEATHER_OR_AMBIENT_NAME_RE.test(clean) || !isAmbientWeatherMentionOnly(text, clean)) return true
  }

  const { named, actions, clauses, narration } = collectClausePersonExtracts(text, { allowSpokenNames: node.role !== 'user' })
  if (named.some(x => normName(x.name) === nameNorm)) return true
  if (actions.some(candidate => normName(candidate) === nameNorm)) return true

  const esc = escapeRegExp(clean)
  if (new RegExp(`(?:^|[，,。；\\s])${esc}\\s*[:：]\\s*[「『“"]`).test(clauses.join('\n'))) return true
  const cleanProse = narration.join('\n')
  if (cleanProse) {
    if (new RegExp(`(?:对|向|朝|跟|同|和|帮|替|喊|唤|叫住|拉住|拦住|迎向|告诉|问起?|拜托|谢过|招呼)\\s*${esc}(?:说道?|问道?|点头|摇头|挥手|[，。！？、])`).test(cleanProse)) {
      return true
    }
    if (new RegExp(`(?:掌柜|老板|老板娘|先生|小姐|姑娘|大夫|师父|道长|捕头|信使|伙计|学徒|管家|护卫|侍女)${esc}`).test(cleanProse)) {
      return true
    }
    if (new RegExp(`\\b${esc}\\b\\s*(?:said|asked|replied|whispered|walked|stepped|entered|knocked|nodded|smiled|looked|turned)`, 'i').test(cleanProse)) {
      return true
    }
  }
  const st = node?.state?.[clean]
  if (st && typeof st === 'object' && !Array.isArray(st) && Object.keys(st).some(k => PERSON_STATE_KEY_RE.test(k))) {
    return true
  }
  return false
}

function findCharacterEvidenceOnPath(path, name, { preferredNodeId = '', knownNames = null } = {}) {
  const clean = clip(name, 60)
  if (!clean || !isValidCharacterName(clean)) return null
  const pathById = new Map(path.map((n, idx) => [n.id, { node: n, idx }]))
  if (preferredNodeId && pathById.has(preferredNodeId)) {
    const { node, idx } = pathById.get(preferredNodeId)
    if (hasPositivePersonEvidenceInNode(node, clean, { knownNames })) {
      return {
        sourceNodeId: node.id,
        turnLabel: turnLabelFor(path, idx),
        snippet: extractSnippetAround(visibleStoryText(node.text ?? ''), clean),
      }
    }
  }
  for (let i = 0; i < path.length; i++) {
    const node = path[i]
    if (hasPositivePersonEvidenceInNode(node, clean, { knownNames })) {
      return {
        sourceNodeId: node.id,
        turnLabel: turnLabelFor(path, i),
        snippet: extractSnippetAround(visibleStoryText(node.text ?? ''), clean),
      }
    }
  }
  return null
}

function findBestNodeAndSnippet(path, name, preferredNodeId = '') {
  const clean = clip(name, 60)
  if (!clean) return null
  const pathById = new Map(path.map((n, idx) => [n.id, { node: n, idx }]))
  if (preferredNodeId && pathById.has(preferredNodeId)) {
    const { node, idx } = pathById.get(preferredNodeId)
    const text = visibleStoryText(node.text ?? '')
    if (hasVisibleTextMatch(text, clean)) {
      return {
        sourceNodeId: node.id,
        turnLabel: turnLabelFor(path, idx),
        snippet: extractSnippetAround(text, clean),
      }
    }
  }
  for (let i = 0; i < path.length; i++) {
    const node = path[i]
    const text = visibleStoryText(node.text ?? '')
    if (hasVisibleTextMatch(text, clean)) {
      return {
        sourceNodeId: node.id,
        turnLabel: turnLabelFor(path, i),
        snippet: extractSnippetAround(text, clean),
      }
    }
  }
  return null
}

function extractSnippetAround(text, name) {
  const normalized = visibleStoryText(text ?? '').replace(/\r\n/g, '\n')
  if (!name) return normalized.replace(/\s+/g, ' ').trim().slice(0, 120)
  const lines = normalized.split('\n').map(l => l.trim()).filter(Boolean)
  const hitLine = lines.find(l => l.toLowerCase().includes(name.toLowerCase()))
  if (hitLine) return hitLine.slice(0, 140)
  const idx = normalized.toLowerCase().indexOf(name.toLowerCase())
  if (idx >= 0) {
    const start = Math.max(0, idx - 24)
    return normalized.slice(start, start + 140).replace(/\s+/g, ' ').trim()
  }
  return normalized.replace(/\s+/g, ' ').trim().slice(0, 120)
}

function summarizeStateRecord(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return ''
  const parts = []
  for (const key of ['身份', '职业', '定位', '性格', '外貌', '简介', 'role', 'summary', 'title']) {
    const v = val[key]
    if (typeof v === 'string' && v.trim()) parts.push(v.trim())
    else if (Array.isArray(v) && typeof v[0] === 'string' && v[0].trim()) parts.push(v[0].trim())
  }
  return clip(parts.join('；'), 180)
}

function buildKnownCharacterNorms({ roster = [], actors = [] } = {}) {
  const known = new Set()
  for (const r of roster) {
    const n = normName(r?.name)
    if (n) known.add(n)
  }
  for (const a of actors) {
    const n = normName(a?.name)
    if (n) known.add(n)
    for (const al of a?.aliases ?? []) {
      const k = normName(al)
      if (k) known.add(k)
    }
  }
  return known
}

function collectVisibleCastMentions({ path, excludedNorms, roster = [], actors = [], focusName = '' }) {
  const found = new Map()
  const knownNames = buildKnownCharacterNorms({ roster, actors })
  const record = (name, idx, node, { role = '', summary = '', snippet = '' } = {}) => {
    const clean = clip(name, 40)
    if (!isValidCharacterName(clean, excludedNorms)) return
    const key = normName(clean)
    const cleanSnippet = clip(snippet, 160) || extractSnippetAround(node.text ?? '', clean)
    const existing = found.get(key)
    if (existing) {
      existing.lastIdx = Math.max(existing.lastIdx, idx)
      if (!existing.role && role) existing.role = clip(role, 60)
      if (!existing.summary && summary) existing.summary = clip(summary, 240)
      return
    }
    found.set(key, {
      name: clean,
      role: clip(role, 60),
      summary: clip(summary, 240),
      personality: '',
      appearance: '',
      background: '',
      speechStyle: '',
      snippet: cleanSnippet,
      sourceNodeId: node.id,
      turnLabel: turnLabelFor(path, idx),
      keywords: [clean],
      firstIdx: idx,
      lastIdx: idx,
    })
  }

  for (let i = 0; i < path.length; i++) {
    const node = path[i]
    const text = visibleStoryText(node.text ?? '')
    if (!text) continue
    const lines = text.replace(/\r\n/g, '\n').split('\n')
    for (const line of lines) {
      const m = line.match(COLON_LINE_RE)
      if (m) {
        const speaker = normalizeColonSpeaker((m[1] || m[2] || '').trim())
        const spoken = m[3].trim()
        const looksStaticDesc = isStaticColonDescription(speaker, spoken, { knownNames })
        if (speaker && speaker.length <= 16 && !/^\d+$/.test(speaker) && !looksStaticDesc) {
          record(speaker, i, node, {
            role: msg`对话出场人物`,
            summary: clip(spoken, 120),
            snippet: clip(line.trim(), 140),
          })
        }
      }
    }
    // Extract explicit introductions and clause-lead person-action prose characters via shared hearsay/object-safe scanner.
    const { named, actions } = collectClausePersonExtracts(text, { allowSpokenNames: node.role !== 'user' })
    for (const nm of named) {
      record(nm.name, i, node, {
        role: msg`剧情登场人物`,
        summary: '',
        snippet: clip(nm.snippet, 140) || extractSnippetAround(text, nm.name),
      })
    }
    if (node.role !== 'user') {
      for (const name of actions) {
        record(name, i, node, {
          role: msg`剧情登场人物`,
        })
      }
    }
    for (const r of roster) {
      const rName = clip(r?.name, 40)
      if (rName && hasVisibleTextMatch(text, rName)) {
        record(rName, i, node, {
          role: clip(r.role, 60) || msg`剧情登场人物`,
          summary: clip(r.summary || r.appearance, 160),
          snippet: extractSnippetAround(text, rName),
        })
      }
    }
    if (node.state && typeof node.state === 'object' && !Array.isArray(node.state)) {
      for (const [rawKey, rawVal] of Object.entries(node.state)) {
        if (!rawVal || typeof rawVal !== 'object' || Array.isArray(rawVal)) continue
        const keyName = clip(rawKey, 40)
        if (!isValidCharacterName(keyName, excludedNorms)) continue
        if (!Object.keys(rawVal).some(k => PERSON_STATE_KEY_RE.test(k))) continue
        if (!hasVisibleTextMatch(text, keyName)) continue
        record(keyName, i, node, {
          role: msg`剧情登场人物`,
          summary: summarizeStateRecord(rawVal),
          snippet: extractSnippetAround(text, keyName),
        })
      }
    }
  }

  const focus = clip(focusName, 40)
  if (focus && isValidCharacterName(focus, excludedNorms)) {
    const hit = findCharacterEvidenceOnPath(path, focus, { knownNames })
    if (hit) {
      const idx = path.findIndex(n => n.id === hit.sourceNodeId)
      const node = path[idx >= 0 ? idx : path.length - 1]
      if (node) {
        record(focus, idx >= 0 ? idx : 0, node, {
          role: msg`指定人物`,
          summary: hit.snippet ? `于剧情中出场：${hit.snippet.slice(0, 80)}` : '',
          snippet: hit.snippet,
        })
      }
    }
  }

  return found
}

function fallbackExtractNpcs({ path, excludedNorms, roster = [], actors = [], focusName = '' }) {
  return [...collectVisibleCastMentions({ path, excludedNorms, roster, actors, focusName }).values()]
    .map(({ firstIdx, lastIdx, ...rest }) => rest)
}

export async function previewSaveNpcs({ store, engine, chatId, nodeId = null, focusName = '' } = {}) {
  const chat = await store.getChat(chatId)
  const { active, path, tip, sourceNode } = sliceChatBranch(chat, nodeId)
  const [card, allActors] = await Promise.all([
    chat.cardId !== DIRECT_CARD ? store.getCard(chat.cardId).catch(() => null) : Promise.resolve(null),
    store.actors.list(),
  ])

  const excludedActorIds = new Set([chat.playerActorId, ...(chat.actorIds ?? [])].filter(Boolean))
  const excludedNorms = new Set([
    '你', '我', '玩家', '主角', '旁白', '系统', 'user', 'player', 'narrator', 'system', 'gm', 'dm', 'kp',
  ])
  if (chat.names?.user) excludedNorms.add(normName(chat.names.user))
  if (isCoC(chat) && chat.coc7?.investigator?.name) excludedNorms.add(normName(chat.coc7.investigator.name))
  for (const actor of allActors) {
    if (excludedActorIds.has(actor.id)) {
      excludedNorms.add(normName(actor.name))
      for (const alias of actor.aliases ?? []) excludedNorms.add(normName(alias))
    }
  }

  const rawPlayerName = clip(chat.names?.user || '', 40)
  const transcript = branchTranscript(path, { playerName: rawPlayerName || '玩家', charName: card?.name || chat.names?.char })
  let aiCandidates = null
  if (engine?.askHelper && transcript.trim()) {
    try {
      const focusHint = clip(focusName, 40)
      const reply = await engine.askHelper(chat, {
        system: [
          '你是剧情人物整理助手。请仅从下方「当前分支至截止节点」的剧情消息中识别真实出场的配角 / NPC。',
          '不要包含玩家主角、已绑定人物卡，也不要包含虚构或尚未出场的角色；未知字段可留空，禁止脑补未出现的设定。',
          '只输出合法 JSON（不要 markdown 代码块）：',
          '{"candidates":[{"name":"人物姓名","role":"身份/职业定位","summary":"一句话简介(<=100字)","personality":"性格表现","appearance":"外貌描写","background":"来历/背景","speechStyle":"说话口吻","snippet":"引用当前分支里该人物实际出场的一句代表性原文片段","sourceNodeId":"对应消息 nodeId","chronicleSummary":"本局出场经历摘要","keywords":["关键词"]}]}',
        ].join('\n'),
        messages: [{
          role: 'user',
          content: [
            `故事：${card?.name || chat.title || '当前故事'}`,
            excludedNorms.size ? `排除人物（勿列入候选）：${[...excludedNorms].join('、')}` : '',
            focusHint ? `用户特别指定查找人物：${focusHint}` : '',
            `当前分支对话（仅限到 node:${sourceNode.id} 为止）：\n${transcript}`,
          ].filter(Boolean).join('\n\n'),
        }],
      })
      aiCandidates = tryParseJsonArray(reply)
    } catch {
      aiCandidates = null
    }
  }

  const roster = card?.media?.roster ?? []
  const knownNames = buildKnownCharacterNorms({ roster, actors: allActors })
  const normalizedAi = []
  const seenKeys = new Set()
  if (Array.isArray(aiCandidates)) {
    for (const row of aiCandidates) {
      const name = clip(row?.name, 40)
      const key = normName(name)
      if (!isValidCharacterName(name, excludedNorms) || seenKeys.has(key)) continue
      const grounded = findCharacterEvidenceOnPath(path, name, {
        preferredNodeId: clip(row?.sourceNodeId, 60),
        knownNames,
      })
      if (!grounded) continue
      seenKeys.add(key)
      const rawSnippet = clip(row?.snippet, 160)
      const groundedNode = path.find(n => n.id === grounded.sourceNodeId)
      const snippetOk = rawSnippet && groundedNode && hasVisibleTextMatch(visibleStoryText(groundedNode.text ?? ''), rawSnippet.slice(0, 36))
      normalizedAi.push({
        name,
        role: clip(row?.role, 60),
        summary: clip(row?.summary, 240),
        personality: clip(row?.personality, 1500),
        appearance: clip(row?.appearance, 1500),
        background: clip(row?.background, 2000),
        speechStyle: clip(row?.speechStyle, 800),
        snippet: snippetOk ? rawSnippet : grounded.snippet,
        sourceNodeId: grounded.sourceNodeId,
        turnLabel: grounded.turnLabel,
        keywords: Array.isArray(row?.keywords) ? row.keywords.map(k => clip(k, 24)).filter(Boolean).slice(0, 6) : [name],
        chronicleSummary: clip(row?.chronicleSummary, 600),
      })
    }
  }

  const fallbackList = fallbackExtractNpcs({ path, excludedNorms, roster, actors: allActors, focusName })
  const mergedRaw = [...normalizedAi]
  for (const fb of fallbackList) {
    const key = normName(fb.name)
    if (seenKeys.has(key)) continue
    seenKeys.add(key)
    mergedRaw.push(fb)
  }

  const candidates = mergedRaw.map((item, index) => {
    const nameKey = normName(item.name)
    const exactMatches = allActors.filter(a => normName(a.name) === nameKey)
    const aliasMatches = allActors.filter(a => normName(a.name) !== nameKey && (a.aliases ?? []).some(al => normName(al) === nameKey))
    const nameMatches = [...exactMatches, ...aliasMatches].map(actorSummary)
    return {
      candidateId: `cand_${sourceNode.id}_${index}`,
      name: item.name,
      role: item.role,
      summary: item.summary,
      personality: item.personality,
      appearance: item.appearance,
      background: item.background,
      speechStyle: item.speechStyle,
      snippet: item.snippet,
      sourceNodeId: item.sourceNodeId || sourceNode.id,
      turnLabel: item.turnLabel || turnLabelFor(path, path.length - 1),
      nameMatches,
      chronicle: {
        storyTitle: clip(chat.title || card?.name || '', 80),
        summary: item.chronicleSummary || (item.snippet ? `在「${chat.title || card?.name || '本局'}」中作为${item.role || '剧中人物'}登场：${item.snippet.slice(0, 90)}` : `于「${chat.title || card?.name || '本局'}」登场`),
        changes: item.role ? `本局身份：${item.role}` : '',
        keywords: item.keywords?.length ? item.keywords : [item.name],
        importance: 2,
        pinned: false,
      },
    }
  })

  const branchChoices = active.map((n, idx) => ({
    id: n.id,
    role: n.role,
    label: turnLabelFor(active, idx),
    preview: visibleStoryText(n.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 70),
  }))

  return {
    operationId: `npc_${randomBytes(6).toString('hex')}`,
    chatId: chat.id,
    chatTitle: chat.title || card?.name || '',
    cardId: chat.cardId,
    cardName: card?.name || '',
    branchTipId: tip.id,
    sourceNodeId: sourceNode.id,
    turnLabel: turnLabelFor(path, path.length - 1),
    focusName: clip(focusName, 40),
    branchChoices,
    candidates,
  }
}

export async function applySaveNpcs({ store, chatId, body } = {}) {
  const operationId = clip(body?.operationId, 80)
  if (!operationId) throw httpError(400, msg`缺少操作标识 operationId`)

  const chat = await store.getChat(chatId)
  const prior = chat.castSaveLedger?.[operationId]
  if (prior?.kind === 'npcs' && prior.result) {
    return { ...prior.result, duplicate: true, reused: true }
  }

  const active = withoutHidden(activePath(chat))
  const tip = active.at(-1) ?? chat.nodes?.root
  const activeIds = new Set(active.map(n => n.id))
  const cutoffNodeId = clip(body?.sourceNodeId, 80) || tip?.id
  const expectedTipId = clip(body?.expectedTipId, 80)
  if (cutoffNodeId && !activeIds.has(cutoffNodeId)) {
    throw httpError(409, msg`当前对话分支已变更，请刷新预览后重试`, { code: 'BRANCH_CHANGED' })
  }
  if (expectedTipId && tip?.id !== expectedTipId) {
    throw httpError(409, msg`当前对话进度或分支已变更，请刷新预览后重试`, { code: 'BRANCH_CHANGED' })
  }

  const cutoffIndex = active.findIndex(n => n.id === cutoffNodeId)
  const rawItems = Array.isArray(body?.items) ? body.items : []
  const items = rawItems.filter(it => it && it.selected === true)
  if (!items.length) throw httpError(400, msg`请至少选择一位要保存的剧中人物`)

  const [existingActors, card] = await Promise.all([
    store.actors.list(),
    chat.cardId !== DIRECT_CARD ? store.getCard(chat.cardId).catch(() => null) : Promise.resolve(null),
  ])
  const knownNames = buildKnownCharacterNorms({ roster: card?.media?.roster ?? [], actors: existingActors })
  const batchCreatedNames = new Set()
  const validated = []

  for (const item of items) {
    const name = clip(item.name, 60)
    if (!name) throw httpError(400, msg`候选人物名称不能为空`)
    if (!isValidCharacterName(name)) {
      throw httpError(400, msg`「${name}」是设定或变量字段，缺少有效出场人物身份，无法保存`, { code: 'EVIDENCE_MISSING' })
    }
    const itemSourceNodeId = clip(item.sourceNodeId, 80) || cutoffNodeId
    const through = active.findIndex(n => n.id === itemSourceNodeId)
    if (through < 0 || through > cutoffIndex) {
      throw httpError(409, msg`候选人物来源消息已不在当前分支上，请刷新预览后重试`, { code: 'BRANCH_CHANGED' })
    }
    const branchSlice = active.slice(0, through + 1)
    const originalName = clip(item.originalName, 60)
    const itemSnippet = clip(item.snippet, 160)
    const evidenceDirect = findCharacterEvidenceOnPath(branchSlice, name, { preferredNodeId: itemSourceNodeId, knownNames })
    const evidenceOrig = !evidenceDirect && originalName && isValidCharacterName(originalName)
      ? findCharacterEvidenceOnPath(branchSlice, originalName, { preferredNodeId: itemSourceNodeId, knownNames })
      : null
    const evidenceViaOrigAndSnippet = Boolean(
      evidenceOrig
      && itemSnippet
      && branchSlice.some(n => hasVisibleTextMatch(visibleStoryText(n.text ?? ''), itemSnippet.slice(0, 36))),
    )
    if (!evidenceDirect && !evidenceViaOrigAndSnippet) {
      throw httpError(400, msg`「${name}」在当前分支可见正文中缺少有效出场证据，仅物品描述或背景提及无法保存`, { code: 'EVIDENCE_MISSING' })
    }
    const resolution = item.resolution === 'link' ? 'link' : 'create'
    if (resolution === 'link') {
      const targetId = clip(item.targetActorId, 80)
      if (!targetId) throw httpError(400, msg`关联人物时必须指定目标人物 ID`)
      const existing = existingActors.find(a => a.id === targetId) || await store.actors.get(targetId)
      validated.push({ item, name, itemSourceNodeId, resolution, existing })
    } else {
      const key = normName(name)
      const matches = existingActors.filter(a => normName(a.name) === key)
      if ((matches.length || batchCreatedNames.has(key)) && item.confirmDuplicate !== true) {
        throw httpError(
          409,
          msg`人物库中已存在同名人物「${name}」，请确认关联已有或选择另建同名卡`,
          { code: 'DUPLICATE_NAME', matches: matches.map(actorSummary) },
        )
      }
      batchCreatedNames.add(key)
      validated.push({ item, name, itemSourceNodeId, resolution, existing: null })
    }
  }

  const actorOps = validated.map(entry => {
    const { item, name, itemSourceNodeId, resolution, existing } = entry
    const addChronicle = item.addChronicle !== false
    const ch = item.chronicle && typeof item.chronicle === 'object' ? item.chronicle : {}
    const chronicleEntry = addChronicle && clip(ch.summary, 1200)
      ? {
          ...(typeof ch.id === 'string' && ch.id.trim() ? { id: ch.id.trim() } : {}),
          storyTitle: clip(ch.storyTitle || chat.title || '', 80),
          summary: clip(ch.summary, 1200),
          changes: clip(ch.changes, 400),
          keywords: Array.isArray(ch.keywords) ? ch.keywords.map(k => clip(k, 24)).filter(Boolean).slice(0, 6) : [],
          importance: Math.max(1, Math.min(3, Math.round(Number(ch.importance) || 2))),
          pinned: Boolean(ch.pinned),
        }
      : null

    if (resolution === 'link' && existing) {
      return {
        actorId: existing.id,
        resolution: 'link',
        name,
        candidateId: clip(item.candidateId, 80),
        sourceNodeId: itemSourceNodeId,
        updateProfile: item.updateProfile === true,
        overwriteFields: Boolean(item.overwriteFields),
        profile: item,
        chronicleEntry,
      }
    }
    return {
      actorId: newActorId(),
      resolution: 'create',
      name,
      confirmDuplicate: item.confirmDuplicate === true,
      candidateId: clip(item.candidateId, 80),
      sourceNodeId: itemSourceNodeId,
      chronicleEntry,
      createInput: {
        kind: 'npc',
        name,
        group: clip(item.group, 40),
        summary: clip(item.summary || (item.role ? `${item.role}` : ''), 240),
        personality: clip(item.personality, 3000),
        appearance: clip(item.appearance, 2000),
        background: clip(item.background, 4000),
        speechStyle: clip(item.speechStyle, 1000),
      },
    }
  })

  return store.commitCastSaveBatch({
    kind: 'npcs',
    operationId,
    chatId,
    actorOps,
    duplicateMessage: name => msg`人物库中已存在同名人物「${name}」，请确认关联已有或选择另建同名卡`,
    prepareChat: nextChat => rebuildPrompt(store, nextChat),
    syncActorResult: (result, actorId, written) => {
      for (const row of result.saved ?? []) {
        if (row.actor?.id === actorId) row.actor = written
      }
    },
    buildChatUpdate: ({ latestChat, workingActors, commitToken }) => {
      const nextChat = structuredClone(latestChat)
      const saved = actorOps.map(op => ({
        candidateId: op.candidateId,
        sourceNodeId: op.sourceNodeId,
        resolution: op.resolution,
        actor: workingActors.get(op.actorId),
        chronicleAdded: Boolean(op.chronicleEntry),
      }))
      const addedActorIds = actorOps.map(op => op.actorId)

      const latestActive = withoutHidden(activePath(nextChat))
      const latestTip = latestActive.at(-1) ?? nextChat.nodes?.root
      const latestActiveIds = new Set(latestActive.map(n => n.id))
      const branchChanged = Boolean(
        (expectedTipId && !latestActiveIds.has(expectedTipId))
        || (cutoffNodeId && !latestActiveIds.has(cutoffNodeId))
        || validated.some(v => v.itemSourceNodeId && !latestActiveIds.has(v.itemSourceNodeId)),
      )

      const result = {
        ok: true,
        boundToChat: body?.bindToChat === true,
        sourceChatId: chat.id,
        sourceNodeId: cutoffNodeId || tip?.id || 'root',
        saved,
        actorIds: addedActorIds,
      }

      let castChanged = false
      if (body?.bindToChat === true && addedActorIds.length) {
        if (branchChanged) {
          result.boundToChat = false
          result.bindingConflict = 'BRANCH_CHANGED'
          result.bindingConflictMessage = msg`对话已切换到其他分支，人物卡已存入人物库但未自动带入新分支`
          result.actorIds = []
        } else {
          const pcId = nextChat.playerActorId || ''
          const beforeIds = new Set(nextChat.actorIds ?? [])
          const npcIdsToBind = addedActorIds.filter(aid => aid && aid !== pcId)
          const mergedIds = [...new Set([...(nextChat.actorIds ?? []).filter(aid => aid && aid !== pcId), ...npcIdsToBind])]
          castChanged = mergedIds.length !== beforeIds.size || mergedIds.some(aid => !beforeIds.has(aid))
          nextChat.actorIds = mergedIds
          result.actorIds = npcIdsToBind
          result.boundToChat = npcIdsToBind.length > 0
          if (npcIdsToBind.length < addedActorIds.length) {
            result.skippedPcConflict = true
          }
        }
      }

      nextChat.castSaveLedger ??= {}
      nextChat.castSaveLedger[operationId] = {
        kind: 'npcs',
        at: new Date().toISOString(),
        sourceNodeId: result.sourceNodeId,
        activeTipId: latestTip?.id || tip?.id || 'root',
        actorIds: result.actorIds,
        commitToken,
        result,
      }
      return { nextChat, castChanged, result }
    },
  })
}

/**
 * Inspect the active branch for characters who have visibly appeared in story prose ("在场人物")
 * vs standalone actor cards bound to this chat ("已带入人物卡"), plus current departure/join state.
 */
export function detectAppearingCharacters({ chat, card = null, activeActors = [], allActors = [] } = {}) {
  const active = withoutHidden(activePath(chat))
  const excludedPcNorms = new Set(['你', '我', '玩家', '主角', '旁白', '系统', 'user', 'player', 'narrator', 'system', 'gm', 'dm', 'kp'])
  if (chat?.names?.user) excludedPcNorms.add(normName(chat.names.user))
  if (isCoC(chat) && chat.coc7?.investigator?.name) excludedPcNorms.add(normName(chat.coc7.investigator.name))
  const boundPc = chat?.playerActorId ? allActors.find(a => a.id === chat.playerActorId) : null
  if (boundPc) {
    excludedPcNorms.add(normName(boundPc.name))
    for (const al of boundPc.aliases ?? []) excludedPcNorms.add(normName(al))
  }

  const roster = card?.media?.roster ?? []
  const defaultCastIds = new Set(card?.defaultCast?.actorIds ?? [])
  const boundNpcIds = new Set(chat?.actorIds ?? [])
  const mentions = collectVisibleCastMentions({
    path: active,
    excludedNorms: excludedPcNorms,
    roster,
    actors: [...activeActors, ...allActors],
  })

  // Count primary names and aliases across NPC library actors so ambiguous shared aliases do not mis-attribute characters.
  const npcPrimaryCounts = new Map()
  const npcAliasCounts = new Map()
  const nonPcActors = allActors.filter(a => a?.id && a.kind !== 'pc' && a.id !== chat?.playerActorId)
  for (const a of nonPcActors) {
    const pk = normName(a.name)
    if (pk) npcPrimaryCounts.set(pk, (npcPrimaryCounts.get(pk) ?? 0) + 1)
    const seenLocal = new Set([pk])
    for (const al of a.aliases ?? []) {
      const ak = normName(al)
      if (!ak || seenLocal.has(ak)) continue
      seenLocal.add(ak)
      npcAliasCounts.set(ak, (npcAliasCounts.get(ak) ?? 0) + 1)
    }
  }

  // Also check if any known NPC actor (bound or uniquely named/aliased in actor library) is mentioned in visible prose.
  const candidateActors = new Map()
  for (const actor of activeActors) if (actor?.id && boundNpcIds.has(actor.id)) candidateActors.set(actor.id, actor)
  for (const actor of nonPcActors) if (!candidateActors.has(actor.id)) candidateActors.set(actor.id, actor)

  for (const actor of candidateActors.values()) {
    const isBound = boundNpcIds.has(actor.id)
    const primaryName = clip(actor.name, 40)
    const primaryNorm = normName(primaryName)
    const usableAliases = (actor.aliases ?? [])
      .map(s => clip(s, 40))
      .filter(s => {
        const ak = normName(s)
        if (!ak || ak === primaryNorm || excludedPcNorms.has(ak)) return false
        if (isBound) return true
        // Never use an alias if another library actor owns it as primary name or multiple unbound actors share it.
        if (npcPrimaryCounts.has(ak)) return false
        return (npcAliasCounts.get(ak) ?? 0) === 1
      })
    const namesToCheck = [primaryName, ...usableAliases].filter(s => s && !excludedPcNorms.has(normName(s)))
    if (!namesToCheck.length) continue
    for (let i = 0; i < active.length; i++) {
      const text = visibleStoryText(active[i].text ?? '')
      if (!text) continue
      const matchedName = namesToCheck.find(nm => {
        if (!hasVisibleTextMatch(text, nm)) return false
        const isAliasMatch = normName(nm) !== primaryNorm
        const weatherAmbiguous = WEATHER_OR_AMBIENT_NAME_RE.test(nm)
        if ((isAliasMatch || !isBound || weatherAmbiguous) && isAmbientWeatherMentionOnly(text, nm)) return false
        if (isAliasMatch && !isBound) {
          return hasPositivePersonEvidenceInNode(active[i], nm, { knownNames: null })
        }
        if (weatherAmbiguous && !hasPositivePersonEvidenceInNode(active[i], nm, { knownNames: null })) return false
        return true
      })
      if (matchedName) {
        const key = normName(actor.name)
        if (!key) continue
        const matchedNorm = normName(matchedName)
        if (matchedNorm !== key && mentions.has(matchedNorm)) {
          const aliasEntry = mentions.get(matchedNorm)
          const hasSeparatePrimaryOwner = nonPcActors.some(a => a.id !== actor.id && normName(a.name) === matchedNorm)
          if (!hasSeparatePrimaryOwner) {
            mentions.delete(matchedNorm)
            if (!mentions.has(key)) {
              mentions.set(key, {
                ...aliasEntry,
                name: actor.name,
                role: clip(actor.summary, 60) || aliasEntry.role || (isBound ? msg`已带入人物卡` : msg`人物库已有`),
              })
            }
          }
        }
        const existing = mentions.get(key)
        if (existing) {
          existing.lastIdx = Math.max(existing.lastIdx, i)
        } else if (isBound || npcPrimaryCounts.get(key) === 1 || matchedNorm !== key) {
          mentions.set(key, {
            name: actor.name,
            role: clip(actor.summary, 60) || (isBound ? msg`已带入人物卡` : msg`人物库已有`),
            summary: clip(actor.summary, 160),
            snippet: extractSnippetAround(text, matchedName),
            sourceNodeId: active[i].id,
            turnLabel: turnLabelFor(active, i),
            firstIdx: i,
            lastIdx: i,
          })
        }
      }
    }
  }

  const departedList = departedCharactersOnPath(chat, active)
  const departedByNorm = new Map()
  const departedByActorId = new Map()
  for (const d of departedList) {
    if (d.name) departedByNorm.set(normName(d.name), d)
    if (d.actorId) departedByActorId.set(d.actorId, d)
  }
  const pendingList = pendingTransitionsOnPath(chat, active)
  const pendingByNorm = new Map()
  for (const tr of pendingList) {
    if (tr.name) pendingByNorm.set(normName(tr.name), tr)
  }

  const uniqueWhere = (list, pred) => {
    const hits = list.filter(pred)
    return hits.length === 1 ? hits[0] : null
  }
  const hasAlias = (actor, key) => (actor.aliases ?? []).some(al => normName(al) === key)

  const findActorMatch = name => {
    const key = normName(name)
    if (!key) return null
    const bound = activeActors.filter(a => boundNpcIds.has(a.id))
    return uniqueWhere(bound, a => normName(a.name) === key)
      || bound.find(a => normName(a.name) === key)
      || uniqueWhere(bound, a => hasAlias(a, key))
      || uniqueWhere(nonPcActors, a => normName(a.name) === key)
      || uniqueWhere(nonPcActors, a => hasAlias(a, key))
      || uniqueWhere(allActors, a => normName(a.name) === key)
      || null
  }

  // Also check if any mention entry is exclusively an ambient weather reference matched by a known ambient name.
  const list = []
  const seenActorIds = new Set()
  for (const [key, item] of mentions.entries()) {
    const matchedActor = findActorMatch(item.name)
    if (matchedActor?.id) {
      if (seenActorIds.has(matchedActor.id)) continue
      seenActorIds.add(matchedActor.id)
    }
    const dep = departedByNorm.get(key)
      || (matchedActor ? departedByActorId.get(matchedActor.id) || departedByNorm.get(normName(matchedActor.name)) : null)
    // Authoritative departed status from settled transition ledger: recall/hearsay in later turns must not put a departed character back in scene.
    const isDeparted = Boolean(dep)
    const pendingTr = pendingByNorm.get(key) || (matchedActor ? pendingByNorm.get(normName(matchedActor.name)) : null)
    const isJoiningPending = pendingTr?.kind === 'npc_join'
    const isRoster = roster.some(r => normName(r?.name) === key)
    const isDefaultCast = Boolean(matchedActor && defaultCastIds.has(matchedActor.id))
    const boundToChat = Boolean(matchedActor && boundNpcIds.has(matchedActor.id))
    list.push({
      name: item.name,
      role: item.role,
      summary: item.summary,
      snippet: item.snippet,
      sourceNodeId: item.sourceNodeId,
      turnLabel: item.turnLabel,
      actorId: matchedActor?.id ?? null,
      boundToChat,
      hasSavedActor: Boolean(matchedActor),
      isBuiltIn: Boolean(isRoster || isDefaultCast),
      inScene: !isDeparted && !isJoiningPending,
      departed: isDeparted,
      departReason: isDeparted ? (dep.reason || '') : '',
      pendingAction: pendingTr
        ? (pendingTr.kind === 'npc_join' ? 'joining' : (pendingTr.kind === 'npc_leave' || pendingTr.kind === 'scene_depart') ? 'leaving' : null)
        : null,
    })
  }

  // Also include departed characters whose original appearance was pre-compaction (only settled transition remains on visible path).
  for (const dep of departedList) {
    const key = normName(dep.name)
    if (mentions.has(key)) continue
    const matchedActor = dep.actorId ? allActors.find(a => a.id === dep.actorId) : findActorMatch(dep.name)
    if (matchedActor?.id && seenActorIds.has(matchedActor.id)) continue
    if (matchedActor?.id) seenActorIds.add(matchedActor.id)
    const pendingTr = pendingByNorm.get(key)
    list.push({
      name: dep.name,
      role: matchedActor ? (clip(matchedActor.summary, 60) || msg`已带入人物卡`) : msg`已退场人物`,
      summary: '',
      snippet: '',
      sourceNodeId: dep.nodeId,
      turnLabel: '',
      actorId: matchedActor?.id ?? dep.actorId ?? null,
      boundToChat: Boolean(matchedActor && boundNpcIds.has(matchedActor.id)),
      hasSavedActor: Boolean(matchedActor),
      isBuiltIn: Boolean(roster.some(r => normName(r?.name) === key) || (matchedActor && defaultCastIds.has(matchedActor.id))),
      inScene: false,
      departed: true,
      departReason: dep.reason || '',
      pendingAction: pendingTr?.kind === 'npc_join' ? 'joining' : null,
    })
  }

  return {
    list,
    departedNames: departedList.map(d => d.name),
    pendingTransitions: pendingList,
  }
}

// The old dialogue scan can discover people, but only a saved user decision
// sets participation. The record and its ID outlive the evidence that found it.
export function npcParticipantsFor(chat, appearing, boundActors, roster = []) {
  const boundIds = new Set(boundActors.map(actor => actor.id))
  const rosterNames = new Set(roster.map(entry => normName(entry?.name)))
  const rosterAliases = new Map()
  for (const entry of roster) {
    if (!entry?.name) continue
    for (const alias of String(entry.aliases ?? '').split(/[,，、;；\n]+/).map(normName).filter(Boolean)) {
      if (!rosterNames.has(alias)) rosterAliases.set(alias, rosterAliases.has(alias) ? null : entry)
    }
  }
  const participants = new Map((chat.npcParticipants ?? []).map(npc => [npc.id, {
    ...npc,
    boundToChat: boundIds.has(npc.actorId),
  }]))
  const merge = (id, person) => {
    const key = normName(person.name)
    const byActor = person.actorId && [...participants.values()].find(npc => npc.actorId === person.actorId)
    const matches = [...participants.values()].filter(npc =>
      normName(npc.name) === key && (!person.actorId || !npc.actorId || npc.actorId === person.actorId))
    const existing = participants.get(id) || byActor || (matches.length === 1 ? matches[0] : null)
    const actorId = existing?.actorId || person.actorId || null
    const stableId = existing?.id || id
    participants.set(stableId, {
      ...existing,
      ...person,
      id: stableId,
      actorId,
      active: existing?.active ?? true,
      boundToChat: boundIds.has(actorId),
    })
  }
  for (const person of appearing) {
    const { inScene, departed, departReason, pendingAction, ...identity } = person
    const rosterEntry = person.boundToChat ? null : rosterAliases.get(normName(person.name))
    if (rosterEntry?.player) continue
    if (rosterEntry?.name) {
      identity.name = rosterEntry.name
      identity.actorId = rosterEntry.actorId || null
      identity.isBuiltIn = true
    }
    const id = person.boundToChat ? `actor:${person.actorId}` : `story:${normName(identity.name)}`
    merge(id, identity)
  }
  for (const actor of boundActors) {
    merge(`actor:${actor.id}`, { name: actor.name, actorId: actor.id, hasSavedActor: true })
  }
  const pcName = normName(chat.names?.user)
  return [...participants.values()].filter(npc => (npc.actorId === null || npc.actorId !== chat.playerActorId) && normName(npc.name) !== pcName)
}

export function rememberNpcParticipant(chat, npc) {
  chat.npcParticipants ??= []
  const record = {
    id: npc.id,
    name: npc.name,
    actorId: npc.actorId,
    active: npc.active,
    ...(npc.reason !== undefined ? { reason: npc.reason } : {}),
  }
  const index = chat.npcParticipants.findIndex(other => other.id === npc.id)
  if (index === -1) chat.npcParticipants.push(record)
  else chat.npcParticipants[index] = record
}
