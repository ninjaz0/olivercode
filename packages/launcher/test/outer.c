#define WIN32_LEAN_AND_MEAN
#include <windows.h>
// A private outer job cleans this test's browsers between independent cases.
BOOL release_browsers(HANDLE job) { (void)job; return FALSE; }
