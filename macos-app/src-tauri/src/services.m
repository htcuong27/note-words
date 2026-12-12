#import <AppKit/AppKit.h>

extern bool nw_save_selection(const char *text);

@interface NWServices : NSObject
@end

@implementation NWServices
- (void)saveToNoteWords:(NSPasteboard *)board userData:(NSString *)data error:(NSString **)error {
    NSString *text = [board stringForType:NSPasteboardTypeString];
    if (!text || !nw_save_selection(text.UTF8String)) {
        NSBeep();
    }
}
@end

void nw_register_services(void) {
    static NWServices *provider;
    provider = [NWServices new];
    NSApp.servicesProvider = provider;
}

void nw_set_book_icon(NSStatusItem *item) {
    NSImage *book = [NSImage imageWithSystemSymbolName:@"book" accessibilityDescription:@"NoteWords"];
    book.template = YES;
    item.button.image = book;
    item.button.imagePosition = NSImageLeft;
}
