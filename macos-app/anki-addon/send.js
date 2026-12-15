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
  // Keep unique pasteboard alive briefly so macOS can finish delivering send-only service.
  delay(3)
} finally {
  board.releaseGlobally
}
