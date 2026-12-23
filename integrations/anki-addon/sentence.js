(() => {
  const selection = window.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed) return ''
  let range = selection.getRangeAt(0)
  // Anki's editor renders fields in shadow roots.
  let active = document.activeElement
  while (active?.shadowRoot) {
    const inner = active.shadowRoot.getSelection?.()
    if (inner?.rangeCount && !inner.isCollapsed) range = inner.getRangeAt(0)
    active = active.shadowRoot.activeElement
  }
  const selected = range.toString()
  if (!selected.trim()) return ''
  let block = range.commonAncestorContainer
  if (block.nodeType === Node.TEXT_NODE) block = block.parentNode
  while (block.parentElement && getComputedStyle(block).display.startsWith('inline')) {
    block = block.parentElement
  }

  function side(before) {
    const part = document.createRange()
    part.selectNodeContents(block)
    if (before) part.setEnd(range.startContainer, range.startOffset)
    else part.setStart(range.endContainer, range.endOffset)
    const fragment = part.cloneContents()
    fragment.querySelectorAll('script,style,[hidden],rt').forEach(el => el.remove())
    fragment.querySelectorAll('br,hr,div,p,li,tr').forEach(el => {
      if (before) el.after('\n')
      else el.before('\n')
    })
    const lines = fragment.textContent.split('\n')
    return before ? lines.at(-1) : lines[0]
  }

  const left = side(true)
  const line = left + selected + side(false)
  const offset = left.length + selected.search(/\S/)
  const sentence = new Intl.Segmenter('en', {granularity: 'sentence'})
    .segment(line).containing(offset)?.segment || ''
  return sentence.replace(/\s+/g, ' ').trim()
})()
