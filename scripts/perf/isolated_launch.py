"""Launch a Windows executable on an isolated, hidden desktop and keep it there.

Used by the Phase 0.5 performance baseline so measurements never touch the user's
desktop, focus, or WebView2 profile. Prints `LAUNCHED pid=<pid> t0_ms=<utc_ms>`
and waits until the process exits while holding a handle to the hidden desktop.
"""
import ctypes
import ctypes.wintypes as wt
import os
import sys
import time

user32 = ctypes.WinDLL("user32", use_last_error=True)
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)


class STARTUPINFOW(ctypes.Structure):
    _fields_ = [
        ("cb", wt.DWORD),
        ("lpReserved", wt.LPWSTR),
        ("lpDesktop", wt.LPWSTR),
        ("lpTitle", wt.LPWSTR),
        ("dwX", wt.DWORD),
        ("dwY", wt.DWORD),
        ("dwXSize", wt.DWORD),
        ("dwYSize", wt.DWORD),
        ("dwXCountChars", wt.DWORD),
        ("dwYCountChars", wt.DWORD),
        ("dwFillAttribute", wt.DWORD),
        ("dwFlags", wt.DWORD),
        ("wShowWindow", wt.WORD),
        ("cbReserved2", wt.WORD),
        ("lpReserved2", ctypes.c_void_p),
        ("hStdInput", wt.HANDLE),
        ("hStdOutput", wt.HANDLE),
        ("hStdError", wt.HANDLE),
    ]


class PROCESS_INFORMATION(ctypes.Structure):
    _fields_ = [
        ("hProcess", wt.HANDLE),
        ("hThread", wt.HANDLE),
        ("dwProcessId", wt.DWORD),
        ("dwThreadId", wt.DWORD),
    ]


user32.CreateDesktopW.argtypes = [
    wt.LPCWSTR,
    wt.LPCWSTR,
    ctypes.c_void_p,
    wt.DWORD,
    wt.DWORD,
    ctypes.c_void_p,
]
user32.CreateDesktopW.restype = wt.HANDLE
user32.CloseDesktop.argtypes = [wt.HANDLE]
user32.CloseDesktop.restype = wt.BOOL
kernel32.CreateProcessW.argtypes = [
    wt.LPCWSTR,
    wt.LPWSTR,
    ctypes.c_void_p,
    ctypes.c_void_p,
    wt.BOOL,
    wt.DWORD,
    ctypes.c_void_p,
    wt.LPCWSTR,
    ctypes.POINTER(STARTUPINFOW),
    ctypes.POINTER(PROCESS_INFORMATION),
]
kernel32.CreateProcessW.restype = wt.BOOL
kernel32.CloseHandle.argtypes = [wt.HANDLE]
kernel32.CloseHandle.restype = wt.BOOL
kernel32.WaitForSingleObject.argtypes = [wt.HANDLE, wt.DWORD]
kernel32.WaitForSingleObject.restype = wt.DWORD


def parse_args(argv):
    opts = {"exe": None, "args": "", "workdir": "", "desktop": "BalsaPerfDesk", "port": ""}
    i = 0
    while i < len(argv):
        key = argv[i]
        val = argv[i + 1] if i + 1 < len(argv) else ""
        if key == "--args":
            opts["args"] = val
            i += 2
        elif key == "--workdir":
            opts["workdir"] = val
            i += 2
        elif key == "--desktop":
            opts["desktop"] = val
            i += 2
        elif key == "--port":
            opts["port"] = val
            i += 2
        else:
            opts["exe"] = key
            i += 1
    if not opts["exe"]:
        raise SystemExit("usage: isolated_launch.py <exe> [--args <line>] [--workdir <dir>] [--desktop <name>] [--port <cdp>]")
    return opts


def main():
    opts = parse_args(sys.argv[1:])
    if opts["port"]:
        os.environ["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"] = f"--remote-debugging-port={opts['port']}"

    hdesk = user32.CreateDesktopW(opts["desktop"], None, None, 0, 0x01FF, None)
    if not hdesk:
        print(f"ERROR CreateDesktopW failed: {ctypes.get_last_error()}", flush=True)
        sys.exit(1)

    si = STARTUPINFOW()
    si.cb = ctypes.sizeof(STARTUPINFOW)
    si.lpDesktop = opts["desktop"]
    pi = PROCESS_INFORMATION()
    cmd = f'"{opts["exe"]}"' + (f" {opts['args']}" if opts["args"] else "")
    cmdline = ctypes.create_unicode_buffer(cmd)
    t0_ms = int(time.time() * 1000)
    ok = kernel32.CreateProcessW(
        None,
        cmdline,
        None,
        None,
        False,
        0x00000008,  # DETACHED_PROCESS: no console window
        None,
        opts["workdir"] or None,
        ctypes.byref(si),
        ctypes.byref(pi),
    )
    if not ok:
        err = ctypes.get_last_error()
        user32.CloseDesktop(hdesk)
        print(f"ERROR CreateProcessW failed: {err}", flush=True)
        sys.exit(1)

    kernel32.CloseHandle(pi.hThread)
    print(f"LAUNCHED pid={pi.dwProcessId} t0_ms={t0_ms}", flush=True)
    kernel32.WaitForSingleObject(pi.hProcess, 0xFFFFFFFF)
    kernel32.CloseHandle(pi.hProcess)
    user32.CloseDesktop(hdesk)
    print("EXITED", flush=True)


if __name__ == "__main__":
    main()
