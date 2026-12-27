// Match only the packaged brick instructions. Cards made by previous releases keep their own event tables.
export const sceneRule = '承接玩家刚才对谁说了什么、提到了哪件事。让对方依据性格、关系和亲身所知回应这个具体意思；可以犹豫、反对、反问或安静相处。玩家在追问、插话、学习或拒绝时，给这段互动留出空间。只有行动、主动换题、明确跳时或场上已成立的原因才推动场景变化。迫在眼前的危险和规则判定按实处理，交代玩家能够察觉的因果，到玩家能做决定的地方停。剧本目标和待办事项可以跨轮等待；尊重已经改变的后果。'
const oldChoiceHeading = /结尾给出四个「([^」\n]+)」接下来可以做的事：(?=\r?\n<choices>)/u
export const sceneChoiceHeading = '闲聊、追问、道谢、道别和语言练习时省略整个选项块；玩家主动求选项，或眼前确有需要玩家权衡后果的决定时，才写以下行动选项：'
export const hasSceneChoices = prompt => oldChoiceHeading.test(prompt) || String(prompt ?? '').includes(sceneChoiceHeading)
export const sceneChoiceReminder = '闲聊省略 <choices>。玩家要提示或遇到实际抉择才给 <choices>…</choices> 里的四个行动选项，普通生活行动不附检定'
export const oldChoiceReminder = '结尾 <choices>…</choices> 里的四个行动选项（之前的回复里没有也照写）'
export const checkChoiceRule = '只有行动的结果不确定且失败有具体代价时，才在该选项行尾加 【检定|属性|DC数字】。普通交流和日常小事直接进行，整组选项可以没有检定。'
const backgroundMove = '- 下一步的条件满足时，只在变量更新中推进对应世界动向。玩家主动打听、亲眼看到，或变化已经影响眼前的人和事，才写进正文。其余情况不安排手机通知、闲话等转述，也不把后台变化写入主角线索或人物记忆。'
const backgroundMoveEn = '- When the next step is justified, advance its world variable. Mention it only if the player seeks it out, witnesses it, or it already affects the people or action here. Otherwise keep it offstage, including news alerts, small talk, player clues and character memories.'
export function currentStoryBricks(text, { conditionalChoices = false } = {}) {
  if (typeof text !== 'string') return text
  const current = conditionalChoices ? text.replaceAll(oldChoiceReminder, sceneChoiceReminder) : text
  return current.replace(/<(random_event_rules|world_move_rules)>[\s\S]*?<\/\1>/gi, block => block.split('\n').flatMap(line => {
    const s = line.trim()
    if (s.startsWith('程序每轮替你抽一次随机事件，结果在下面。')) return '本轮的抽取结果是备选事件。'
    if (s.startsWith('- 只有这件事在这里根本不可能发生（地方不对、要来的人已经在场）')) return '- 先看玩家正在做什么。追问、谈心、拒绝、练习或场合不符时可以略过这次抽取。'
    if (s.startsWith('- 否则这件事这一轮必须写进正文：')) return '- 发生条件齐备且与眼前行动自然相连时，写出能被在场人察觉的征兆，留给玩家回应。'
    if (s === '- 写完回头看一眼：正文里有没有这件事？没有就补上再交。') return []
    if (s.startsWith('- 否则它往后走一步：把变量改成下一步，用一两句让') || s.startsWith('- 因果成立就更新世界变量。只有在场人物能察觉')) return backgroundMove
    if (s.startsWith('The code draws a random event for you each turn;')) return 'The draw below is a possible event this turn.'
    if (s.startsWith('- Only if it could not happen here at all (the wrong place,')) return '- A follow-up, refusal, private conversation or unsuitable scene can let the draw pass.'
    if (s.startsWith('- Otherwise it must be in this turn')) return '- Introduce it only when the current action and circumstances lead into it. Leave the response to the player.'
    if (s.startsWith('- When you have written, look back once: is it in the story?')) return []
    if (s.startsWith('- Otherwise it moves one step on: set its variable to the next step, and let ') || s.startsWith('- Advance its variable when justified. Surface news only')) return backgroundMoveEn
    return line
  }).join('\n'))
    .replace(oldChoiceHeading, sceneChoiceHeading)
    .replaceAll('四项方向各不相同，至少一项出人意料。', '选项贴着当前场景，允许追问、拒绝或继续眼前的事。')
    .replace(/- 行动选项：每组挑 1 到 2 个有风险的，[^\n]*其余的不加，不要每个都加。/g, '- ' + checkChoiceRule)
    .replaceAll('行动选项里挑 1 到 2 个有风险的，行尾加 【检定|属性|DC数字】，成功的收获要比其余选项多；', checkChoiceRule)
}
