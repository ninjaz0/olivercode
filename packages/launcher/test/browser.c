// Separate test executable, never copied to the desktop. Register only this
// fixture in this process. No changes to the user's browser or registry.
#define wmain launch_test
#include "../launch.c"
#undef wmain
#include "../browser.c"
#include <stdio.h>

int wmain(int argc, wchar_t **argv) {
    wchar_t self[4096];
    DWORD n = GetModuleFileNameW(NULL, self, ARRAYSIZE(self));
    if (!n || n >= ARRAYSIZE(self)) return 1;
    if (argc < 3 || wcscmp(argv[1], L"fixture")) {
        remember(self);
        return launch_test(argc, argv);
    }
    BOOL renderer = !wcscmp(argv[2], L"renderer");
    // A browser's own helper is another program, with no window of its own.
    BOOL helper = !wcscmp(argv[2], L"helper");
    if (!renderer && !helper && wcscmp(argv[2], L"hidden")) {
        HWND w = CreateWindowExW(0, L"STATIC", L"OliverCode test", WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                                  0, 0, 120, 70, NULL, NULL, NULL, NULL);
        if (!w) return 2;
        ShowWindow(w, SW_SHOWNOACTIVATE);
        if (!IsWindowVisible(w)) return 5;
    }
    if (!wcscmp(argv[2], L"visible")) {
        STARTUPINFOW si = {0};
        si.cb = sizeof(si);
        PROCESS_INFORMATION pi;
        wchar_t cmd[] = L"fixture.exe fixture renderer --type=renderer";
        if (!CreateProcessW(self, cmd, NULL, NULL, FALSE, CREATE_NO_WINDOW,
                            NULL, NULL, &si, &pi)) return 3;
        CloseHandle(pi.hProcess);
        CloseHandle(pi.hThread);
        wchar_t other[] = L"helper.exe fixture helper";
        if (!CreateProcessW(L"helper.exe", other, NULL, NULL, FALSE, CREATE_NO_WINDOW,
                            NULL, NULL, &si, &pi)) return 6;
        CloseHandle(pi.hProcess);
        CloseHandle(pi.hThread);
    }
    FILE *f;
    if (_wfopen_s(&f, argv[2], L"w")) return 4;
    fprintf(f, "%lu", GetCurrentProcessId());
    fclose(f);
    for (int i = 0; i < 600 && GetFileAttributesW(L"done") == INVALID_FILE_ATTRIBUTES; i++) {
        MSG msg;
        while (PeekMessageW(&msg, NULL, 0, 0, PM_REMOVE)) DispatchMessageW(&msg);
        Sleep(25);
    }
    return 0;
}
