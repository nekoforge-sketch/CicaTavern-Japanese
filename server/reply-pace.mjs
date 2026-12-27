const scenes = {
  auto: '让当前交流决定篇幅。寒暄、倾听、确认可以很短。玩家追问缘由、交换心事、需要理解后果时，把眼前这件事说清楚。',
  everyday: '让人物接住玩家的话题。搭话可以自然停顿，谈心时可以多说；不需要借新事件收尾。',
  adventure: '普通行动只交代结果。遇到危险、线索或关键转折时，写清发生了什么、玩家能察觉什么、眼下要面对什么。停在玩家还可以决定下一步的地方。',
  mystery: '盘问先回应具体问题。找到线索时交代可见证据和信息来源，给玩家判断、质疑和追问的余地。',
  practice: '优先用故事设定的对白语言自然交谈。给玩家把话说完的机会，根据约定纠错；玩家请教时可以讲清楚。',
}

export function cleanReplyPace(value) {
  if (value === null) return null
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const { mode, scene = 'auto', length = 150 } = value
  if (!['short', 'smart', 'fixed'].includes(mode) || !Object.hasOwn(scenes, scene) ||
      !Number.isInteger(length) || length < 1 || length > 8000) return undefined
  return { mode, scene, length }
}

export function replyPaceRule(value) {
  const pace = cleanReplyPace(value)
  if (!pace) return ''
  if (pace.mode === 'fixed') {
    return '本轮正文约 ' + pace.length + ' 字（上下浮动两成以内），只计叙事正文，不含状态栏、变量更新等标签块。'
  }
  const rule = pace.mode === 'short'
    ? '用一到三句正文回应，必要时带一个动作。关键变化写清结果即可，少做复述和重复描写。'
    : scenes[pace.scene]
  return rule + ' 到玩家可以接话、行动或决定时就停。不要代替玩家行动。玩家这轮明确要求展开或简述时，按本轮要求处理。简短要求只针对正文，所需的状态更新照常输出。'
}
