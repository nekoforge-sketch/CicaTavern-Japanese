export const proofSeparators = (() => {
  try { return new RegExp('[\\s\\p{P}\\p{S}]', 'gu') }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return /[\s!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~，。！？；：、（）【】《》「」『』“”‘’…—·]/g
  }
})()
