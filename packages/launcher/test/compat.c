// Test-only build exercising the old Windows API path on current runners.
#define WIN32_LEAN_AND_MEAN
#define _WIN32_WINNT 0x0A00
#include <windows.h>

static BOOL bind_job(HANDLE job, HANDLE child) {
    if (GetEnvironmentVariableW(L"OC_TEST_DENY_BINDING",NULL,0)) return FALSE;
    return AssignProcessToJobObject(job,child);
}
#define UpdateProcThreadAttribute(...) (SetLastError(ERROR_NOT_SUPPORTED), FALSE)
#define AssignProcessToJobObject bind_job
#include "../launch.c"
