// oc-launch.exe engine-pid desktop-pid-or-0 Local\OliverCode-<uuid> -- program args...
// oc-launch.exe --stop launcher-pid Local\OliverCode-<uuid>
// No protocol or diagnostic output. Only this process owns the anonymous job.
#define WIN32_LEAN_AND_MEAN
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <wchar.h>
#include <stdlib.h>

BOOL release_browsers(HANDLE job);

static BOOL WINAPI console_event(DWORD type) {
    // A NULL handler would also make the child ignore Ctrl+C.
    if (type == CTRL_C_EVENT || type == CTRL_BREAK_EVENT) return TRUE;
    // The engine died and took our console with it. Windows ends this process once the handler
    // returns, or after five seconds. wmain sees the same event and exits first, so hold on:
    // leaving now would close the job and the user's browser along with it.
    Sleep(4500);
    return FALSE;
}

static HANDLE owner(const wchar_t *arg) {
    DWORD pid = wcstoul(arg, NULL, 10);
    HANDLE h = OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
    FILETIME born, mine, end, kernel, user;
    if (!h || !GetProcessTimes(h, &born, &end, &kernel, &user) ||
        !GetProcessTimes(GetCurrentProcess(), &mine, &end, &kernel, &user) ||
        CompareFileTime(&born, &mine) > 0) return NULL; // PID already reused
    return h;
}

static BOOL unsupported(DWORD err) {
    return err == ERROR_NOT_SUPPORTED || err == ERROR_INVALID_PARAMETER ||
           err == ERROR_CALL_NOT_IMPLEMENTED;
}

static BOOL launch(HANDLE job, wchar_t *line, PROCESS_INFORMATION *pi) {
    STARTUPINFOEXW si = {0};
    STARTUPINFOW *s = &si.StartupInfo;
    s->cb = sizeof(si);
    // In a pseudoconsole, let Windows inherit the console itself. For pipes,
    // retain Node's three redirected handles, without touching their contents.
    DWORD mode;
    BOOL pipes = !GetConsoleMode(GetStdHandle(STD_INPUT_HANDLE), &mode);
    DWORD flags = GetConsoleCP() ? 0 : CREATE_NO_WINDOW;
    if (pipes) {
        s->dwFlags = STARTF_USESTDHANDLES;
        s->hStdInput = GetStdHandle(STD_INPUT_HANDLE);
        s->hStdOutput = GetStdHandle(STD_OUTPUT_HANDLE);
        s->hStdError = GetStdHandle(STD_ERROR_HANDLE);
    }
    SIZE_T size = 0;
    InitializeProcThreadAttributeList(NULL, 1, 0, &size);
    si.lpAttributeList = malloc(size);
    if (!si.lpAttributeList ||
        !InitializeProcThreadAttributeList(si.lpAttributeList, 1, 0, &size)) return FALSE;

    // CreateProcessW can modify its input. Keep the original for the old OS path.
    wchar_t *copy = _wcsdup(line);
    if (!copy) return FALSE;
    BOOL started = UpdateProcThreadAttribute(si.lpAttributeList, 0,
        PROC_THREAD_ATTRIBUTE_JOB_LIST, &job, sizeof(job), NULL, NULL) &&
        CreateProcessW(NULL, copy, NULL, NULL, pipes, flags | EXTENDED_STARTUPINFO_PRESENT,
                       NULL, NULL, s, pi);
    DWORD err = GetLastError();
    DeleteProcThreadAttributeList(si.lpAttributeList);
    free(si.lpAttributeList);
    free(copy);
    if (started || !unsupported(err)) return started;

    s->cb = sizeof(*s);
    if (!CreateProcessW(NULL, line, NULL, NULL, pipes, flags | CREATE_SUSPENDED,
                        NULL, NULL, s, pi)) return FALSE;
    if (AssignProcessToJobObject(job, pi->hProcess) && ResumeThread(pi->hThread) == 1)
        return TRUE;
    TerminateProcess(pi->hProcess, ERROR_PROCESS_ABORTED);
    WaitForSingleObject(pi->hProcess, INFINITE);
    return FALSE;
}

int wmain(int argc, wchar_t **argv) {
    if (argc < 4 || wcsncmp(argv[3], L"Local\\OliverCode-", 17)) return ERROR_BAD_ARGUMENTS;
    HANDLE stop = CreateEventW(NULL, TRUE, FALSE, argv[3]);
    DWORD existing = GetLastError();
    if (!stop) return ERROR_OPEN_FAILED;
    if (argc == 4 && !wcscmp(argv[1], L"--stop")) {
        if (!SetEvent(stop)) return ERROR_WRITE_FAULT;
        // Close may race the launcher's very first instruction. Keep the signal
        // alive until that launcher exits. The PID is used only for waiting.
        if (existing != ERROR_ALREADY_EXISTS) {
            HANDLE launcher = OpenProcess(SYNCHRONIZE, FALSE, wcstoul(argv[2], NULL, 10));
            if (launcher) WaitForSingleObject(launcher, 4000);
        }
        return 0;
    }
    if (argc < 6 || wcscmp(argv[4], L"--")) return ERROR_BAD_ARGUMENTS;
    wchar_t *cmd = GetCommandLineW();
    // Skip only our own executable and the fixed ASCII header. Never rebuild
    // the rest from argv: in particular cmd.exe must see the original quoting.
    if (*cmd == L'"') {
        cmd = wcschr(cmd + 1, L'"');
        if (!cmd) return ERROR_BAD_ARGUMENTS;
    }
    cmd = wcsstr(cmd, L" -- ");
    if (!cmd || !SetConsoleCtrlHandler(console_event, TRUE)) return ERROR_BAD_ARGUMENTS;

    HANDLE wait[4] = {NULL, stop, owner(argv[1])};
    DWORD n = 3;
    if (wcscmp(argv[2], L"0")) wait[n++] = owner(argv[2]);
    if (WaitForMultipleObjects(n - 1, wait + 1, FALSE, 0) != WAIT_TIMEOUT)
        return ERROR_CANCELLED;

    HANDLE job = CreateJobObjectW(NULL, NULL);
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = {0};
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if (!job || !SetInformationJobObject(job, JobObjectExtendedLimitInformation,
                                         &limits, sizeof(limits))) return ERROR_ACCESS_DENIED;
    PROCESS_INFORMATION pi = {0};
    if (!launch(job, cmd + 4, &pi)) return ERROR_PROCESS_ABORTED;
    CloseHandle(pi.hThread);
    // The child has inherited its working directory. Do not keep a user's
    // project or temporary login directory locked after it changes directory.
    wchar_t systemDir[MAX_PATH];
    UINT length = GetSystemDirectoryW(systemDir, MAX_PATH);
    if (!length || length >= MAX_PATH || !SetCurrentDirectoryW(systemDir))
        return ERROR_DIRECTORY;
    wait[0] = pi.hProcess;
    DWORD code = ERROR_CANCELLED;
    if (WaitForMultipleObjects(n, wait, FALSE, INFINITE) == WAIT_OBJECT_0)
        GetExitCodeProcess(pi.hProcess, &code);
    BOOL released = release_browsers(job);
    if (!released) TerminateJobObject(job, ERROR_CANCELLED);
    CloseHandle(job);
    // The root may itself be the browser retained on a stop request.
    if (!released) WaitForSingleObject(pi.hProcess, INFINITE);
    CloseHandle(pi.hProcess);
    return (int)code;
}
