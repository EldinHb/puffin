// Gives a test run a clipboard of its own, so that nothing gets on the one of whoever runs it. Loaded with DYLD_INSERT_LIBRARIES.
#import <AppKit/AppKit.h>
#import <objc/runtime.h>
#import <stdlib.h>

@interface NSPasteboard (Own)
@end

@implementation NSPasteboard (Own)
+ (NSPasteboard *)ownGeneral {
  static NSPasteboard *own;
  static dispatch_once_t once;
  dispatch_once(&once, ^{ own = [NSPasteboard pasteboardWithUniqueName]; });
  return own;
}
@end

__attribute__((constructor)) static void begin(void) {
  Class all = [NSPasteboard class];
  method_exchangeImplementations(class_getClassMethod(all, @selector(generalPasteboard)), class_getClassMethod(all, @selector(ownGeneral)));
  if ([[[NSPasteboard generalPasteboard] name] isEqualToString:NSPasteboardNameGeneral]) abort();
  setenv("OWN_PASTEBOARD", "1", 1);
}
