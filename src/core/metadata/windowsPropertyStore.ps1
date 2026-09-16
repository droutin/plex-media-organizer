$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8

Add-Type -Language CSharp -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

[StructLayout(LayoutKind.Sequential, Pack = 4)]
public struct PlexorgPropertyKey { public Guid fmtid; public uint pid; }

[StructLayout(LayoutKind.Explicit)]
public struct PlexorgPropVariant {
    [FieldOffset(0)] public ushort vt;
    [FieldOffset(8)] public IntPtr pointer;
    [FieldOffset(8)] public uint uintValue;
    [FieldOffset(16)] public IntPtr pointer2;
}

[ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IPlexorgPropertyStore {
    void GetCount(out uint count);
    void GetAt(uint index, out PlexorgPropertyKey key);
    void GetValue(ref PlexorgPropertyKey key, out PlexorgPropVariant value);
    void SetValue(ref PlexorgPropertyKey key, ref PlexorgPropVariant value);
    void Commit();
}

public static class PlexorgPropertyBridge {
    const int GPS_DEFAULT = 0;
    const int GPS_READWRITE = 2;
    const ushort VT_EMPTY = 0;
    const ushort VT_UI4 = 19;
    const ushort VT_LPWSTR = 31;
    static Guid PropertyStoreId = new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    static extern void SHGetPropertyStoreFromParsingName(string path, IntPtr bindContext, int flags, ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out IPlexorgPropertyStore store);
    [DllImport("propsys.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    static extern void PSGetPropertyKeyFromName(string name, out PlexorgPropertyKey key);
    [DllImport("propsys.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    static extern void PropVariantToStringAlloc(ref PlexorgPropVariant value, [MarshalAs(UnmanagedType.LPWStr)] out string text);
    [DllImport("propsys.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    static extern void InitPropVariantFromStringAsVector(string text, out PlexorgPropVariant value);
    [DllImport("ole32.dll")]
    static extern int PropVariantClear(ref PlexorgPropVariant value);

    static PlexorgPropVariant ToPropVariant(object value) {
        var variant = new PlexorgPropVariant();
        var text = value as string;
        if (text != null) {
            variant.vt = VT_LPWSTR;
            variant.pointer = Marshal.StringToCoTaskMemUni(text);
            return variant;
        }
        var items = value as string[];
        if (items != null) {
            var cleaned = new List<string>();
            foreach (var item in items) cleaned.Add(item.Replace(";", ","));
            InitPropVariantFromStringAsVector(string.Join(";", cleaned), out variant);
            return variant;
        }
        variant.vt = VT_UI4;
        variant.uintValue = Convert.ToUInt32(value);
        return variant;
    }

    public static void Write(string path, Dictionary<string, object> values) {
        IPlexorgPropertyStore store;
        SHGetPropertyStoreFromParsingName(path, IntPtr.Zero, GPS_READWRITE, ref PropertyStoreId, out store);
        try {
            foreach (var entry in values) {
                PlexorgPropertyKey key;
                PSGetPropertyKeyFromName(entry.Key, out key);
                var variant = ToPropVariant(entry.Value);
                try { store.SetValue(ref key, ref variant); }
                finally { PropVariantClear(ref variant); }
            }
            store.Commit();
        } finally {
            Marshal.ReleaseComObject(store);
        }
    }

    public static Dictionary<string, string> Read(string path, string[] names) {
        var result = new Dictionary<string, string>();
        IPlexorgPropertyStore store;
        SHGetPropertyStoreFromParsingName(path, IntPtr.Zero, GPS_DEFAULT, ref PropertyStoreId, out store);
        try {
            foreach (var name in names) {
                PlexorgPropertyKey key;
                PSGetPropertyKeyFromName(name, out key);
                PlexorgPropVariant variant;
                store.GetValue(ref key, out variant);
                try {
                    if (variant.vt != VT_EMPTY) {
                        string text;
                        PropVariantToStringAlloc(ref variant, out text);
                        result[name] = text;
                    }
                } finally {
                    PropVariantClear(ref variant);
                }
            }
        } finally {
            Marshal.ReleaseComObject(store);
        }
        return result;
    }
}
'@

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    try {
        $request = $line | ConvertFrom-Json
        if ($request.op -eq 'write') {
            $values = New-Object 'System.Collections.Generic.Dictionary[string,object]'
            foreach ($property in $request.values.PSObject.Properties) {
                $value = $property.Value
                if ($value -is [string]) { $values[$property.Name] = [string]$value }
                elseif ($value -is [System.Array]) { $values[$property.Name] = [string[]]$value }
                else { $values[$property.Name] = [uint32]$value }
            }
            [PlexorgPropertyBridge]::Write([string]$request.path, $values)
            $response = @{ ok = $true }
        }
        elseif ($request.op -eq 'read') {
            $read = [PlexorgPropertyBridge]::Read([string]$request.path, [string[]]$request.names)
            $response = @{ ok = $true; values = $read }
        }
        else {
            $response = @{ ok = $false; error = "unknown op: $($request.op)" }
        }
    }
    catch {
        $response = @{ ok = $false; error = $_.Exception.Message }
    }
    [Console]::Out.WriteLine(($response | ConvertTo-Json -Compress -Depth 5))
    [Console]::Out.Flush()
}
