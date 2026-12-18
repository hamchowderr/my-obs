// Lists the process ids that have an active capture (microphone) session on any
// active input device, through the Windows Core Audio session API.
// Loaded by presence.ps1 with Add-Type.
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

namespace MyObs {
  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator {
    int EnumAudioEndpoints(int dataFlow, int stateMask, out IMMDeviceCollection devices);
  }
  [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceCollection {
    int GetCount(out int count);
    int Item(int index, out IMMDevice device);
  }
  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice {
    int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
  }
  [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionManager2 {
    int GetAudioSessionControl(IntPtr a, int b, out IntPtr c);
    int GetSimpleAudioVolume(IntPtr a, int b, out IntPtr c);
    int GetSessionEnumerator(out IAudioSessionEnumerator sessions);
  }
  [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionEnumerator {
    int GetCount(out int count);
    int GetSession(int index, out IAudioSessionControl2 session);
  }
  [ComImport, Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionControl2 {
    int GetState(out int state);
    int GetDisplayName(out IntPtr name);
    int SetDisplayName(IntPtr a, IntPtr b);
    int GetIconPath(out IntPtr path);
    int SetIconPath(IntPtr a, IntPtr b);
    int GetGroupingParam(out Guid g);
    int SetGroupingParam(IntPtr a, IntPtr b);
    int RegisterAudioSessionNotification(IntPtr a);
    int UnregisterAudioSessionNotification(IntPtr a);
    int GetSessionIdentifier(out IntPtr id);
    int GetSessionInstanceIdentifier(out IntPtr id);
    int GetProcessId(out uint pid);
  }
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
  class MMDeviceEnumeratorCom { }

  public static class MicSessions {
    const int eCapture = 1, DEVICE_STATE_ACTIVE = 1, AudioSessionStateActive = 1, CLSCTX_ALL = 23;

    public static uint[] ActivePids() {
      var pids = new List<uint>();
      var en = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
      IMMDeviceCollection devs; en.EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE, out devs);
      int n; devs.GetCount(out n);
      for (int i = 0; i < n; i++) {
        IMMDevice dev; devs.Item(i, out dev);
        var iid = typeof(IAudioSessionManager2).GUID; object o;
        if (dev.Activate(ref iid, CLSCTX_ALL, IntPtr.Zero, out o) != 0) continue;
        IAudioSessionEnumerator sessions; ((IAudioSessionManager2)o).GetSessionEnumerator(out sessions);
        int c; sessions.GetCount(out c);
        for (int j = 0; j < c; j++) {
          IAudioSessionControl2 s; sessions.GetSession(j, out s);
          int state; s.GetState(out state);
          uint pid; s.GetProcessId(out pid);
          if (state == AudioSessionStateActive && pid != 0 && !pids.Contains(pid)) pids.Add(pid);
        }
      }
      return pids.ToArray();
    }
  }
}
