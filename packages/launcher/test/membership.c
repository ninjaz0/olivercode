// Hosted CI only. Report registration, window and process state. Never print arguments or URLs.
#include "../browser.c"
#include <stdio.h>

static const wchar_t *family(const wchar_t *path) {
    if (!path) return L"none";
    const wchar_t *base = PathFindFileNameW(path);
    if (!_wcsicmp(base, L"msedge.exe")) return L"edge";
    if (!_wcsicmp(base, L"chrome.exe")) return L"chrome";
    if (!_wcsicmp(base, L"firefox.exe")) return L"firefox";
    return L"other";
}
int wmain(int argc, wchar_t **argv) {
    if (argc>1 && !wcscmp(argv[1],L"show")) {
        HWND w=CreateWindowExW(0,L"STATIC",L"OC test fixture",WS_OVERLAPPEDWINDOW|WS_VISIBLE,
                              0,0,260,100,NULL,NULL,NULL,NULL);
        if (!w) return 1;
        MSG m;
        while (GetMessageW(&m,NULL,0,0)>0) DispatchMessageW(&m);
        return 0;
    }
    load_browsers();
    if(argc>1 && !wcscmp(argv[1], L"installed")) {
        for (DWORD i=0;i<pathCount;i++) if (GetFileAttributesW(paths[i])!=INVALID_FILE_ATTRIBUTES)
            wprintf(L"%ls\n",paths[i]);
        return 0;
    }
    BOOL read=snapshot(NULL);
    wprintf(L"read=%d count=%lu registered=%lu\n",read,count,pathCount);
    for (DWORD i=0;i<count;i++) {
        Member *p=&members[i];
        if (!p->image) continue;
        wprintf(L"%ls %lu %lu window=%d interactive=%d\n",family(p->image),p->pid,p->parent,p->window,interactive(p->process));
    }
    return 0;
}
