#include <windows.h>
#include <delayimp.h>
#include <string.h>

static FARPROC WINAPI load_exe_hook(unsigned int event, PDelayLoadInfo info) {
  if (event == dliNotePreLoadLibrary && info && info->szDll
      && (_stricmp(info->szDll, "node.exe") == 0 || _stricmp(info->szDll, "node.dll") == 0)) {
    HMODULE exe = GetModuleHandleW(nullptr);
    return reinterpret_cast<FARPROC>(exe);
  }
  return nullptr;
}

extern "C" const PfnDliHook __pfnDliNotifyHook2 = load_exe_hook;
