ObjC.import('AppKit')
const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
const text = $.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding)
const board = $.NSPasteboard.pasteboardWithUniqueName
try {
  if (!board.setStringForType(text, $.NSPasteboardTypeString) ||
      !($.NSPerformService('Save to NoteWords', board) ||
        $.NSPerformService('Lưu vào NoteWords', board))) {
    throw Error('NoteWords service unavailable')
  }
} finally {
  // macOS may deliver a send-only service after NSPerformService returns.
  delay(3)
  board.releaseGlobally
}
