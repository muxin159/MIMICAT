using System;
using Microsoft.Win32;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Text;
using System.Runtime.InteropServices;
using System.Collections.Generic;

class ShellIconReader {
    [DllImport("shell32.dll", CharSet=CharSet.Unicode)]
    static extern int SHDefExtractIcon(string file, int index, uint flags, out IntPtr large, IntPtr small, uint size);
    [DllImport("user32.dll")]
    static extern bool DestroyIcon(IntPtr icon);

    [StructLayout(LayoutKind.Sequential)]
    struct ShellSize { public int width, height; }
    [ComImport, Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IImageFactory {
        [PreserveSig] int GetImage(ShellSize size, uint flags, out IntPtr bitmap);
    }
    [DllImport("shell32.dll", CharSet=CharSet.Unicode)]
    static extern int SHCreateItemFromParsingName(string path, IntPtr context, ref Guid iid, out IImageFactory item);
    [DllImport("gdi32.dll")]
    static extern bool DeleteObject(IntPtr handle);

    static string ShellImage(string file) {
        Guid iid = typeof(IImageFactory).GUID;
        IImageFactory item;
        if (SHCreateItemFromParsingName(file, IntPtr.Zero, ref iid, out item) != 0) return "";
        try {
            IntPtr handle;
            // SIIGBF_ICONONLY | SIIGBF_BIGGERSIZEOK
            if (item.GetImage(new ShellSize { width=256, height=256 }, 5, out handle) != 0 || handle == IntPtr.Zero) return "";
            try {
                using (var bitmap = Image.FromHbitmap(handle)) {
                    var bounds = new Rectangle(0, 0, bitmap.Width, bitmap.Height);
                    var bits = bitmap.LockBits(bounds, ImageLockMode.ReadOnly, PixelFormat.Format32bppRgb);
                    try {
                        using (var alpha = new Bitmap(bitmap.Width, bitmap.Height, bits.Stride, PixelFormat.Format32bppArgb, bits.Scan0))
                        using (var stream = new MemoryStream()) {
                            alpha.Save(stream, ImageFormat.Png);
                            return Convert.ToBase64String(stream.ToArray());
                        }
                    } finally { bitmap.UnlockBits(bits); }
                }
            } finally { DeleteObject(handle); }
        } finally { Marshal.ReleaseComObject(item); }
    }

    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct ShellFileInfo {
        public IntPtr icon;
        public int index;
        public uint attributes;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=260)] public string displayName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=80)] public string typeName;
    }
    [DllImport("shell32.dll", CharSet=CharSet.Unicode)]
    static extern IntPtr SHGetFileInfo(string path, uint attributes, ref ShellFileInfo info, uint size, uint flags);

    static string Resource(string file) {
        string ext = Path.GetExtension(file);
        if (ext.Equals(".psd", StringComparison.OrdinalIgnoreCase) &&
            Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.psd\UserChoice", "ProgId", null) == null &&
            String.IsNullOrEmpty(Registry.GetValue(@"HKEY_CLASSES_ROOT\.psd", "", null) as string)) {
            string ps = Registry.GetValue(@"HKEY_CLASSES_ROOT\Photoshop.Image\CurVer", "", null) as string;
            if (!String.IsNullOrEmpty(ps)) {
                string location = Registry.GetValue(@"HKEY_CLASSES_ROOT\" + ps + @"\DefaultIcon", "", null) as string;
                if (!String.IsNullOrEmpty(location)) return location;
            }
        }
        var info = new ShellFileInfo();
        if (SHGetFileInfo(file, 0, ref info, (uint)Marshal.SizeOf(info), 0x1000) != IntPtr.Zero &&
            !String.IsNullOrEmpty(info.displayName) && File.Exists(info.displayName))
            return info.displayName + "," + info.index;
        return null;
    }

    static string Extract(string file, Dictionary<string,string> cache) {
        string resource = Resource(file);
        if (String.IsNullOrWhiteSpace(resource)) return "";
        int index = 0;
        int comma = resource.LastIndexOf(',');
        if (comma >= 0 && Int32.TryParse(resource.Substring(comma+1), out index))
            resource = resource.Substring(0,comma);
        resource = Environment.ExpandEnvironmentVariables(resource.Trim().Trim('"'));
        if (resource == "%1") resource = file;
        if (!Path.IsPathRooted(resource) || !File.Exists(resource)) return "";
        string key = resource + "|" + index;
        string png;
        if (cache.TryGetValue(key, out png)) return png;
        IntPtr handle;
        if (SHDefExtractIcon(resource,index,0,out handle,IntPtr.Zero,256) != 0 || handle == IntPtr.Zero) return "";
        try {
            using (var icon = Icon.FromHandle(handle))
            using (var bitmap = icon.ToBitmap())
            using (var stream = new MemoryStream()) {
                bitmap.Save(stream, ImageFormat.Png);
                png = Convert.ToBase64String(stream.ToArray());
                cache[key] = png;
                return png;
            }
        } finally { DestroyIcon(handle); }
    }

    [STAThread]
    static void Main() {
        var cache = new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
        string line;
        while ((line = Console.ReadLine()) != null) {
            try {
                string file = Encoding.UTF8.GetString(Convert.FromBase64String(line));
                string icon = Extract(file, cache);
                Console.WriteLine(icon.Length > 0 ? icon : ShellImage(file));
            }
            catch { Console.WriteLine(); }
        }
    }
}
