// Release only a visible, registered browser and what it started itself: its own renderers
// and helpers such as a password manager's messaging host. They belong to the user's session.
// The anonymous job stays armed until a complete scan contains nothing else.
#define WIN32_LEAN_AND_MEAN
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <winternl.h>
#include <shellapi.h>
#include <shlwapi.h>
#include <wchar.h>

#pragma comment(lib, "advapi32.lib")
#pragma comment(lib, "user32.lib")
#pragma comment(lib, "shell32.lib")
#pragma comment(lib, "shlwapi.lib")
#pragma comment(lib, "ntdll.lib")

static wchar_t *paths[64];
static DWORD pathCount;

static void remember(const wchar_t *path) {
    if (pathCount == ARRAYSIZE(paths) || PathIsRelativeW(path)) return;
    for (DWORD i = 0; i < pathCount; i++)
        if (!_wcsicmp(paths[i], path)) return;
    wchar_t *copy = _wcsdup(path);
    if (copy) paths[pathCount++] = copy;
}

static void registrations(HKEY hive, REGSAM view) {
    HKEY base;
    if (RegOpenKeyExW(hive, L"SOFTWARE\\Clients\\StartMenuInternet", 0, KEY_READ | view,
                      &base) != ERROR_SUCCESS) return;
    for (DWORD i = 0; i < 128; i++) {
        wchar_t name[320], value[4096];
        DWORD chars = 256, bytes = sizeof(value);
        if (RegEnumKeyExW(base, i, name, &chars, NULL, NULL, NULL, NULL) != ERROR_SUCCESS) break;
        wcscat_s(name, ARRAYSIZE(name), L"\\shell\\open\\command");
        if (RegGetValueW(base, name, NULL, RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ,
                         NULL, value, &bytes) != ERROR_SUCCESS || !*value) continue;
        int argc;
        wchar_t **argv = CommandLineToArgvW(value, &argc);
        if (argv && argc) remember(argv[0]);
        LocalFree(argv);
    }
    RegCloseKey(base);
}

static void load_browsers(void) {
    registrations(HKEY_LOCAL_MACHINE, KEY_WOW64_64KEY);
    registrations(HKEY_LOCAL_MACHINE, KEY_WOW64_32KEY);
    registrations(HKEY_CURRENT_USER, 0);
    const wchar_t *schemes[] = {L"http", L"https"};
    for (int i = 0; i < 2; i++) {
        wchar_t path[4096];
        DWORD len = ARRAYSIZE(path);
        if (AssocQueryStringW(ASSOCF_IS_PROTOCOL, ASSOCSTR_EXECUTABLE, schemes[i], L"open",
                              path, &len) == S_OK) remember(path);
    }
}

// Query just the candidate in our job. Never print, retain or forward arguments.
static BOOL interactive(HANDLE process) {
    struct { UNICODE_STRING line; wchar_t space[32769]; } data = {0};
    // ProcessCommandLineInformation (Windows 8.1+). An unavailable class is a denial.
    if (NtQueryInformationProcess(process, (PROCESSINFOCLASS)60, &data, sizeof(data), NULL) < 0 ||
        !data.line.Length || !data.line.Buffer) return FALSE;
    int argc;
    wchar_t **args = CommandLineToArgvW(data.line.Buffer, &argc);
    if (!args) return FALSE;
    const wchar_t *blocked[] = {L"headless", L"enable-automation", L"test-type", L"marionette",
        L"remote-debugging-port", L"remote-debugging-pipe", L"user-data-dir", L"profile",
        L"puppeteer", L"webdriver", L"type"};
    BOOL ok = TRUE;
    for (int i = 1; ok && i < argc; i++) {
        const wchar_t *s = args[i];
        if (*s != L'-' && *s != L'/') continue;
        s += s[1] == L'-' ? 2 : 1;
        for (size_t j = 0; j < ARRAYSIZE(blocked); j++) {
            size_t n = wcslen(blocked[j]);
            if (!_wcsnicmp(s, blocked[j], n) && (!s[n] || s[n] == L'=')) ok = FALSE;
        }
    }
    LocalFree(args);
    return ok;
}

typedef struct {
    HANDLE process;
    DWORD pid, parent;
    FILETIME born;
    const wchar_t *image;
    BOOL window, keep;
} Member;
static Member members[1024];
static DWORD count;

static BOOL CALLBACK window(HWND hwnd, LPARAM unused) {
    (void)unused;
    if (!IsWindowVisible(hwnd) || (GetWindowLongPtrW(hwnd, GWL_EXSTYLE) & WS_EX_TOOLWINDOW))
        return TRUE;
    DWORD pid = 0;
    GetWindowThreadProcessId(hwnd, &pid);
    for (DWORD i = 0; i < count; i++)
        if (members[i].pid == pid) members[i].window = TRUE;
    return TRUE;
}

// Every process passes through a short state where it has begun to exit but its handle is
// not signalled yet. Windows then refuses to describe or end it, exactly as if we had no
// permission. Only a process that is still there after a moment is a real refusal.
static BOOL leaving(HANDLE process) {
    return WaitForSingleObject(process, 1000) == WAIT_OBJECT_0;
}

static BOOL snapshot(HANDLE job) {
    ULONG_PTR buffer[ARRAYSIZE(members) + 1];
    JOBOBJECT_BASIC_PROCESS_ID_LIST *list = (void *)buffer;
    for (DWORD i = 0; i < count; i++) CloseHandle(members[i].process);
    count = 0;
    if (!QueryInformationJobObject(job, JobObjectBasicProcessIdList, list, sizeof(buffer), NULL) ||
        list->NumberOfProcessIdsInList != list->NumberOfAssignedProcesses ||
        list->NumberOfAssignedProcesses > ARRAYSIZE(members)) return FALSE;
    if (list->NumberOfAssignedProcesses && !pathCount) load_browsers();
    BOOL candidate = FALSE;
    for (DWORD i = 0; i < list->NumberOfAssignedProcesses; i++) {
        Member p = {0};
        p.pid = (DWORD)list->ProcessIdList[i];
        DWORD access = PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE;
        p.process = OpenProcess(access | PROCESS_TERMINATE, FALSE, p.pid);
        if (!p.process && GetLastError() == ERROR_ACCESS_DENIED)
            p.process = OpenProcess(access, FALSE, p.pid);
        if (!p.process && GetLastError() == ERROR_INVALID_PARAMETER) continue; // already gone
        BOOL ours;
        if (!p.process || !IsProcessInJob(p.process, job, &ours)) return FALSE;
        if (!ours || WaitForSingleObject(p.process, 0) == WAIT_OBJECT_0) {
            CloseHandle(p.process);
            continue;
        }
        wchar_t path[4096];
        DWORD length = ARRAYSIZE(path);
        FILETIME end, kernel, user;
        PROCESS_BASIC_INFORMATION bi;
        if (!QueryFullProcessImageNameW(p.process, 0, path, &length) ||
            !GetProcessTimes(p.process, &p.born, &end, &kernel, &user) ||
            NtQueryInformationProcess(p.process, ProcessBasicInformation,
                                      &bi, sizeof(bi), NULL) < 0) {
            BOOL gone = leaving(p.process);
            CloseHandle(p.process);
            if (gone) continue;
            return FALSE;
        }
        p.parent = (DWORD)(ULONG_PTR)bi.Reserved3; // InheritedFromUniqueProcessId
        for (DWORD k = 0; k < pathCount; k++) {
            if (_wcsicmp(path, paths[k])) continue;
            p.image = paths[k];
            candidate = TRUE;
            break;
        }
        members[count++] = p;
    }
    return candidate && EnumWindows(window, 0);
}

BOOL release_browsers(HANDLE job) {
    ULONGLONG start = GetTickCount64();
    for (int pass = 0; pass < 10;) {
        if (!snapshot(job)) return FALSE;
        BOOL visible = FALSE, opening = FALSE;
        for (DWORD i = 0; i < count; i++) {
            Member *p = &members[i];
            if (!p->image || !interactive(p->process)) continue;
            if (p->window) visible = p->keep = TRUE;
            else opening = TRUE;
        }
        // A login command can exit before the browser draws its first window.
        if (!visible && opening && GetTickCount64() - start < 2200) {
            Sleep(50);
            continue;
        }
        if (!visible) return FALSE;
        BOOL changed;
        do {
            changed = FALSE;
            for (DWORD i = 0; i < count; i++) {
                Member *p = &members[i];
                if (p->keep) continue;
                for (DWORD j = 0; j < count; j++) {
                    Member *q = &members[j];
                    // A parent PID may have been reused. A real parent is never younger.
                    if (q->keep && p->parent == q->pid &&
                        CompareFileTime(&p->born, &q->born) >= 0) changed = p->keep = TRUE;
                }
            }
        } while (changed);
        BOOL clean = TRUE;
        for (DWORD i = 0; i < count; i++) {
            Member *p = &members[i];
            if (p->keep) continue;
            clean = FALSE;
            // Terminate only the verified handle. Never reopen by a stale PID.
            if (!TerminateProcess(p->process, ERROR_CANCELLED) && !leaving(p->process))
                return FALSE;
        }
        // Let them finish, so the next scan sees only what is really left.
        for (DWORD i = 0; i < count; i++)
            if (!members[i].keep) leaving(members[i].process);
        if (clean) {
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = {0};
            return SetInformationJobObject(job, JobObjectExtendedLimitInformation,
                                           &limits, sizeof(limits));
        }
        pass++;
    }
    return FALSE;
}
