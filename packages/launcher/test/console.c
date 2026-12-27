// CI only. The Ctrl+Break signal is confined to this test pseudoconsole.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdio.h>
#include <wchar.h>

static volatile LONG got_c, got_break;
static BOOL WINAPI signal_event(DWORD event) {
    if (event == CTRL_C_EVENT) InterlockedIncrement(&got_c);
    else if (event == CTRL_BREAK_EVENT) InterlockedIncrement(&got_break);
    else return FALSE;
    return TRUE;
}

static BOOL member(DWORD pid) {
    ULONG_PTR items[2048];
    JOBOBJECT_BASIC_PROCESS_ID_LIST *list = (void *)items;
    if (!QueryInformationJobObject(NULL, JobObjectBasicProcessIdList, list, sizeof(items), NULL)) return FALSE;
    for (DWORD i=0;i<list->NumberOfProcessIdsInList;i++)
        if (list->ProcessIdList[i] == pid) return TRUE;
    return FALSE;
}

static BOOL CALLBACK check_window(HWND window, LPARAM close) {
    wchar_t title[512];
    if (!IsWindowVisible(window) || !GetWindowTextW(window, title, 512)) return TRUE;
    const char *kind = wcsstr(title,L"OliverCode-Folder-Probe-71c9") ? "folder" :
                       wcsstr(title,L"OliverCode-URL-Probe-71c9") ? "url" :
                       wcsstr(title,L"OliverCode-Edge-Probe-71c9") ? "edge" : NULL;
    if (!kind) return TRUE;
    DWORD pid = 0;
    GetWindowThreadProcessId(window, &pid);
    printf("OC-visible %s pid=%lu inJob=%d\n", kind,pid,member(pid));
    if (close) PostMessageW(window,WM_CLOSE,0,0);
    return TRUE;
}

int wmain(int argc, wchar_t **argv) {
    if (argc == 2 && !wcscmp(argv[1], L"fast")) return 21;
    if (argc == 2 && (!wcscmp(argv[1],L"windows") || !wcscmp(argv[1],L"close"))) {
        printf("OC-windows-sample ownMember=%d\n",member(GetCurrentProcessId()));
        EnumWindows(check_window, !wcscmp(argv[1],L"close"));
        return 0;
    }
    HANDLE out=GetStdHandle(STD_OUTPUT_HANDLE), in=GetStdHandle(STD_INPUT_HANDLE);
    DWORD mode;
    if (!GetConsoleMode(in,&mode) || !SetConsoleMode(in,mode | ENABLE_PROCESSED_INPUT) ||
        !GetConsoleMode(out,&mode) || !SetConsoleMode(out,mode | ENABLE_VIRTUAL_TERMINAL_PROCESSING) ||
        !SetConsoleCtrlHandler(signal_event,TRUE)) return 2;
    printf("\033[?1049h\033[2J\033[HOC-FULLSCREEN\n");
    fflush(stdout);
    CONSOLE_SCREEN_BUFFER_INFO info;
    for (int i=0; i<500;i++) {
        if (got_c && GetConsoleScreenBufferInfo(out,&info) && info.dwSize.X == 112 &&
            info.srWindow.Bottom - info.srWindow.Top + 1 == 33) break;
        Sleep(10);
    }
    if(!got_c || !GetConsoleScreenBufferInfo(out,&info))return 3;
    printf("OC-CTRL-C size=%dx%d\n",(int)info.dwSize.X,info.srWindow.Bottom - info.srWindow.Top + 1);
    fflush(stdout);
    if(!GenerateConsoleCtrlEvent(CTRL_BREAK_EVENT,0))return 4;
    for (int i=0; i<500 && !got_break;i++) Sleep(10);
    if(!got_break)return 5;
    printf("\033[?1049lOC-CTRL-BREAK\n");
    fflush(stdout);
    return 37;
}
