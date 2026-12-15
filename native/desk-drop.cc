#define NAPI_VERSION 10
#include <node_api.h>
#include <windows.h>
#include <ole2.h>
#include <shlobj.h>
#include <shellapi.h>

#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <map>
#include <string>
#include <vector>

namespace {

const char kBase64[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

std::string Base64(const std::string& input) {
  std::string out;
  size_t i = 0;
  while (i + 2 < input.size()) {
    const unsigned char a = static_cast<unsigned char>(input[i++]);
    const unsigned char b = static_cast<unsigned char>(input[i++]);
    const unsigned char c = static_cast<unsigned char>(input[i++]);
    out.push_back(kBase64[a >> 2]);
    out.push_back(kBase64[((a & 3) << 4) | (b >> 4)]);
    out.push_back(kBase64[((b & 15) << 2) | (c >> 6)]);
    out.push_back(kBase64[c & 63]);
  }
  if (i < input.size()) {
    const unsigned char a = static_cast<unsigned char>(input[i]);
    out.push_back(kBase64[a >> 2]);
    if (i + 1 < input.size()) {
      const unsigned char b = static_cast<unsigned char>(input[i + 1]);
      out.push_back(kBase64[((a & 3) << 4) | (b >> 4)]);
      out.push_back(kBase64[(b & 15) << 2]);
    } else {
      out.push_back(kBase64[(a & 3) << 4]);
      out.push_back('=');
    }
    out.push_back('=');
  }
  return out;
}

std::string Utf8(const std::wstring& input) {
  if (input.empty()) return {};
  const int size = WideCharToMultiByte(CP_UTF8, 0, input.c_str(), static_cast<int>(input.size()),
    nullptr, 0, nullptr, nullptr);
  std::string out(static_cast<size_t>(size), '\0');
  WideCharToMultiByte(CP_UTF8, 0, input.c_str(), static_cast<int>(input.size()),
    out.data(), size, nullptr, nullptr);
  return out;
}

FORMATETC FormatFor(unsigned int format) {
  FORMATETC value{};
  value.cfFormat = static_cast<CLIPFORMAT>(format);
  value.dwAspect = DVASPECT_CONTENT;
  value.lindex = -1;
  value.tymed = TYMED_HGLOBAL;
  return value;
}

bool HasFormat(IDataObject* data, unsigned int format) {
  if (!data) return false;
  FORMATETC value = FormatFor(format);
  return data->QueryGetData(&value) == S_OK;
}

unsigned int ShellIdListFormat() {
  static const unsigned int format = RegisterClipboardFormatW(L"Shell IDList Array");
  return format;
}

DWORD EffectFor(IDataObject* data) {
  if (HasFormat(data, CF_HDROP)) return DROPEFFECT_COPY;
  // Desktop namespace items are normally a link/shortcut to a shell folder,
  // not a file move. Offer COPY as well because some shell drag sources only
  // advertise copy.
  return DROPEFFECT_LINK | DROPEFFECT_COPY;
}

void Emit(napi_env env, napi_ref callback, const std::string& text) {  if (!env || !callback) return;
  napi_handle_scope scope;
  if (napi_open_handle_scope(env, &scope) != napi_ok) return;
  napi_value function = nullptr;
  if (napi_get_reference_value(env, callback, &function) == napi_ok && function) {
    napi_value global = nullptr;
    napi_value argument = nullptr;
    napi_value result = nullptr;
    napi_get_global(env, &global);
    napi_create_string_utf8(env, text.c_str(), text.size(), &argument);
    napi_call_function(env, global, function, 1, &argument, &result);
    bool pending = false;
    if (napi_is_exception_pending(env, &pending) == napi_ok && pending) {
      napi_value ignored = nullptr;
      napi_get_and_clear_last_exception(env, &ignored);
    }
  }
  napi_close_handle_scope(env, scope);
}

std::string PointEvent(const char* prefix, POINTL point) {
  char buffer[96];
  snprintf(buffer, sizeof(buffer), "%s:%ld,%ld", prefix, point.x, point.y);
  return buffer;
}

class DropTarget : public IDropTarget {
 public:
  DropTarget(napi_env env, napi_ref callback, HWND hwnd)
    : env_(env), callback_(callback), hwnd_(hwnd) {}

  ~DropTarget() {
    if (env_ && callback_) napi_delete_reference(env_, callback_);
  }

  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID iid, void** result) override {
    if (!result) return E_POINTER;
    if (iid == IID_IUnknown || iid == IID_IDropTarget) {
      *result = static_cast<IDropTarget*>(this);
      AddRef();
      return S_OK;
    }
    *result = nullptr;
    return E_NOINTERFACE;
  }

  ULONG STDMETHODCALLTYPE AddRef() override {
    return static_cast<ULONG>(InterlockedIncrement(&references_));
  }

  ULONG STDMETHODCALLTYPE Release() override {
    const LONG remaining = InterlockedDecrement(&references_);
    if (!remaining) delete this;
    return static_cast<ULONG>(remaining);
  }

  HRESULT STDMETHODCALLTYPE DragEnter(IDataObject* data, DWORD keys, POINTL point, DWORD* effect) override {
    (void)keys;
    (void)point;
    if (!effect) return E_POINTER;
    // The shell exposes namespace items through several format/tymed variants.
    // Accept the drag and decide on Drop; a format query here is what produced
    // the "forbidden" cursor for This PC on some Windows builds.
    inside_ = true;
    currentEffect_ = EffectFor(data);
    *effect = currentEffect_;
    lastPoint_ = point;
    Emit(env_, callback_, PointEvent("enter", point));
    return S_OK;
  }

  HRESULT STDMETHODCALLTYPE DragOver(DWORD keys, POINTL point, DWORD* effect) override {
    (void)keys;
    if (!effect) return E_POINTER;
    *effect = inside_ ? currentEffect_ : DROPEFFECT_NONE;
    if (inside_ && (std::abs(point.x - lastPoint_.x) > 4 || std::abs(point.y - lastPoint_.y) > 4)) {
      lastPoint_ = point;
      Emit(env_, callback_, PointEvent("move", point));
    }
    return S_OK;
  }

  HRESULT STDMETHODCALLTYPE DragLeave() override {
    if (inside_) Emit(env_, callback_, "leave");
    inside_ = false;
    return S_OK;
  }

  HRESULT STDMETHODCALLTYPE Drop(IDataObject* data, DWORD keys, POINTL point, DWORD* effect) override {
    (void)keys;
    if (effect) *effect = currentEffect_;
    if (!data) return S_OK;
    Emit(env_, callback_, PointEvent("drop", point));
    ExtractFiles(data);
    ExtractShellItems(data);
    Emit(env_, callback_, "leave");
    inside_ = false;
    return S_OK;
  }

 private:
  void ExtractFiles(IDataObject* data) {
    FORMATETC format = FormatFor(CF_HDROP);
    STGMEDIUM medium{};
    if (data->GetData(&format, &medium) != S_OK) return;
    const HDROP drop = static_cast<HDROP>(medium.hGlobal);
    const UINT count = DragQueryFileW(drop, 0xFFFFFFFF, nullptr, 0);
    for (UINT index = 0; index < count; index += 1) {
      const UINT length = DragQueryFileW(drop, index, nullptr, 0);
      if (!length) continue;
      std::wstring path(length + 1, L'\0');
      DragQueryFileW(drop, index, path.data(), length + 1);
      path.resize(length);
      Emit(env_, callback_, "file:" + Base64(Utf8(path)));
    }
    ReleaseStgMedium(&medium);
  }

  void ExtractShellItems(IDataObject* data) {
    FORMATETC format = FormatFor(ShellIdListFormat());
    STGMEDIUM medium{};
    if (data->GetData(&format, &medium) != S_OK) return;
    BYTE* base = static_cast<BYTE*>(GlobalLock(medium.hGlobal));
    if (base) {
      const UINT count = *reinterpret_cast<UINT*>(base);
      // CIDA: aoffset[0] is the parent folder; the remaining entries are child
      // item IDs relative to it. Passing a relative child to
      // SHGetNameFromIDList returns nothing, which is why the "Shell IDList
      // Array" arrived but no virtual icon was added.
      const UINT parentOffset = count > 0 ? *reinterpret_cast<UINT*>(base + 4) : 0;
      PIDLIST_ABSOLUTE parent = count > 0
        ? reinterpret_cast<PIDLIST_ABSOLUTE>(base + parentOffset) : nullptr;
      if (count == 1) {
        EmitName(parent);
      } else {
        for (UINT index = 1; index < count; index += 1) {
          const UINT offset = *reinterpret_cast<UINT*>(base + 4 + index * 4);
          PIDLIST_ABSOLUTE child = reinterpret_cast<PIDLIST_ABSOLUTE>(base + offset);
          PIDLIST_ABSOLUTE absolute = ILCombine(parent, child);
          if (absolute) {
            EmitName(absolute);
            CoTaskMemFree(absolute);
          }
        }
      }
      GlobalUnlock(medium.hGlobal);
    }
    ReleaseStgMedium(&medium);
  }

  void EmitName(PIDLIST_ABSOLUTE pidl) {
    if (!pidl) return;
    PWSTR name = nullptr;
    if (SHGetNameFromIDList(pidl, SIGDN_DESKTOPABSOLUTEPARSING, &name) == S_OK && name) {
      Emit(env_, callback_, "shell:" + Base64(Utf8(name)));
      CoTaskMemFree(name);
    }
  }

  LONG references_ = 1;
  napi_env env_ = nullptr;
  napi_ref callback_ = nullptr;
  HWND hwnd_ = nullptr;
  bool inside_ = false;
  DWORD currentEffect_ = DROPEFFECT_COPY;
  POINTL lastPoint_ = {0, 0};
};

std::map<HWND, DropTarget*> g_targets;
bool g_ole_initialized = false;

BOOL CALLBACK CollectChild(HWND hwnd, LPARAM data) {
  reinterpret_cast<std::vector<HWND>*>(data)->push_back(hwnd);
  return TRUE;
}

std::vector<HWND> AllHandles(HWND root) {
  std::vector<HWND> handles;
  handles.push_back(root);
  EnumChildWindows(root, CollectChild, reinterpret_cast<LPARAM>(&handles));
  return handles;
}

bool RegisterOne(HWND hwnd, napi_env env, napi_value callbackValue) {
  napi_ref callback = nullptr;
  if (napi_create_reference(env, callbackValue, 1, &callback) != napi_ok) return false;
  auto* target = new DropTarget(env, callback, hwnd);
  HRESULT status = RegisterDragDrop(hwnd, target);
  if (status == DRAGDROP_E_ALREADYREGISTERED) {
    RevokeDragDrop(hwnd);
    status = RegisterDragDrop(hwnd, target);
  }
  if (FAILED(status)) {
    target->Release();
    return false;
  }
  g_targets[hwnd] = target;
  return true;
}

napi_value Bool(napi_env env, bool value) {
  napi_value result = nullptr;
  napi_get_boolean(env, value, &result);
  return result;
}

napi_value Register(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2] = {nullptr, nullptr};
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  if (argc < 2) return Bool(env, false);
  napi_valuetype type = napi_undefined;
  napi_typeof(env, argv[1], &type);
  if (type != napi_function) return Bool(env, false);
  double handle = 0;
  if (napi_get_value_double(env, argv[0], &handle) != napi_ok || handle <= 0) return Bool(env, false);

  if (!g_ole_initialized) {
    const HRESULT status = OleInitialize(nullptr);
    if (FAILED(status) && status != RPC_E_CHANGED_MODE) return Bool(env, false);
    g_ole_initialized = true;
  }

  const HWND hwnd = reinterpret_cast<HWND>(static_cast<uintptr_t>(handle));
  const std::vector<HWND> handles = AllHandles(hwnd);
  for (HWND target : handles) {
    auto existing = g_targets.find(target);
    if (existing == g_targets.end()) continue;
    RevokeDragDrop(target);
    existing->second->Release();
    g_targets.erase(existing);
  }

  bool registered = false;
  for (HWND target : handles) {
    if (RegisterOne(target, env, argv[1])) registered = true;
  }
  return Bool(env, registered);
}

napi_value Unregister(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1] = {nullptr};
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  double handle = 0;
  if (!argc || napi_get_value_double(env, argv[0], &handle) != napi_ok) return Bool(env, false);
  const HWND hwnd = reinterpret_cast<HWND>(static_cast<uintptr_t>(handle));
  bool removed = false;
  for (HWND target : AllHandles(hwnd)) {
    auto found = g_targets.find(target);
    if (found == g_targets.end()) continue;
    RevokeDragDrop(target);
    found->second->Release();
    g_targets.erase(found);
    removed = true;
  }
  return Bool(env, removed);
}

napi_value RefreshDesktop(napi_env env, napi_callback_info info) {
  (void)info;
  SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, nullptr, nullptr);
  return Bool(env, true);
}

BOOL CALLBACK FindWorkerW(HWND hwnd, LPARAM data) {
  if (FindWindowExW(hwnd, nullptr, L"SHELLDLL_DefView", nullptr)) {
    *reinterpret_cast<HWND*>(data) = hwnd;
    return FALSE;
  }
  return TRUE;
}

HWND DesktopHost() {
  HWND progman = FindWindowW(L"Progman", nullptr);
  if (progman && FindWindowExW(progman, nullptr, L"SHELLDLL_DefView", nullptr)) return progman;
  HWND worker = nullptr;
  EnumWindows(FindWorkerW, reinterpret_cast<LPARAM>(&worker));
  return worker ? worker : progman;
}

void SendToDesktop(HWND hwnd) {
  if (!hwnd || !IsWindow(hwnd)) return;
  HWND host = DesktopHost();
  if (!host) return;
  HWND above = GetWindow(host, GW_HWNDPREV);
  SetWindowPos(hwnd, above ? above : host, 0, 0, 0, 0,
    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
}

napi_value DesktopBottom(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1] = {nullptr};
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  bool array = false;
  if (!argc || napi_is_array(env, argv[0], &array) != napi_ok || !array) return Bool(env, false);
  uint32_t length = 0;
  napi_get_array_length(env, argv[0], &length);
  for (uint32_t index = 0; index < length; index += 1) {
    napi_value item = nullptr;
    double handle = 0;
    if (napi_get_element(env, argv[0], index, &item) != napi_ok) continue;
    if (napi_get_value_double(env, item, &handle) != napi_ok) continue;
    SendToDesktop(reinterpret_cast<HWND>(static_cast<uintptr_t>(handle)));
  }
  return Bool(env, true);
}

napi_value Initialize(napi_env env, napi_value exports) {
  napi_property_descriptor properties[] = {
    {"register", nullptr, Register, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"unregister", nullptr, Unregister, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"refreshDesktop", nullptr, RefreshDesktop, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"desktopBottom", nullptr, DesktopBottom, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, sizeof(properties) / sizeof(properties[0]), properties);
  return exports;
}

}  // namespace

NAPI_MODULE_INIT() {
  return Initialize(env, exports);
}
