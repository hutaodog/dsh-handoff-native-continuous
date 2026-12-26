using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace HandoffNative {
    // Draw directly as a child first. Some GPU compositors draw above all child HWNDs.
    // Only if the pixel check fails, use a non-topmost, no-activation window owned by the host.
    internal sealed class InlineWindow:NativeWindow,IDisposable {
        const string CheckKey="Hutaodog.CodexContextBar.Frame",ChecksKey="Hutaodog.CodexContextBar.Passes";
        const int Popup=unchecked((int)0x80000000);
        const int Child=0x40000000,ClipSiblings=0x04000000,Layered=0x80000,NoActivate=0x08000000;
        const string Title="Hutaodog.CodexContextBar.Inline", Hint="Hutaodog.CodexContextBar.Anchor";
        [StructLayout(LayoutKind.Sequential)] struct Rect {public int Left,Top,Right,Bottom;}
        [StructLayout(LayoutKind.Sequential,Pack=1)] struct Blend {public byte Op,Flags,Alpha,Format;}
        [DllImport("user32.dll")] static extern bool UpdateLayeredWindow(IntPtr hwnd,IntPtr dest,IntPtr xy,ref Size size,IntPtr dc,ref Point source,uint key,ref Blend blend,uint flags);
        [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
        [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
        [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc,IntPtr obj);
        [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
        [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr hwnd);
        [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd,out Rect rect);
        [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr hwnd,ref Point pt);
        [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
        [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr hwnd,int index);
        [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hwnd,IntPtr after,int x,int y,int w,int h,uint flags);
        [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr host,IntPtr after,string cls,string name);
        [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool SetProp(IntPtr hwnd,string name,IntPtr value);
        [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr GetProp(IntPtr hwnd,string name);
        [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr RemoveProp(IntPtr hwnd,string name);
        [DllImport("user32.dll")] static extern IntPtr SetCapture(IntPtr hwnd);
        [DllImport("user32.dll")] static extern bool ReleaseCapture();
        [DllImport("user32.dll")] static extern IntPtr GetCapture();
        [DllImport("user32.dll")] static extern IntPtr GetTopWindow(IntPtr hwnd);
        internal bool Edit,Menu,Dragging,Save,Dirty=true;
        internal Position Pref;
        int start,origin;
        bool moved,hot;
        [StructLayout(LayoutKind.Sequential)] struct Track { public int Size,Flags;public IntPtr Window;public uint Time; }
        [DllImport("user32.dll")] static extern bool TrackMouseEvent(ref Track request);
        Dock current;
        internal InlineWindow(Position pref){Pref=pref;}
        [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h,ref Point pt);
        [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h,uint command);
        [DllImport("user32.dll")] static extern bool InvalidateRect(IntPtr h,IntPtr rect,bool erase);
        [DllImport("user32.dll")] static extern bool UpdateWindow(IntPtr h);
        [DllImport("user32.dll")] static extern IntPtr BeginPaint(IntPtr h, out PaintStruct info);
        [DllImport("user32.dll")] static extern bool EndPaint(IntPtr h, ref PaintStruct info);
        [StructLayout(LayoutKind.Sequential)] struct PaintStruct {
            public IntPtr Dc;public int Erase;public Rect Area;public int Restore,Incremental;
            public long Reserved0,Reserved1,Reserved2,Reserved3;
        }
        Bitmap canvas;
        PaintCheck check;
        DateTime nextCheck;
        int failures,passes;
        bool solid,active;
        IntPtr bound;
        internal bool Owned {get;private set;}
        internal int Painted {get;private set;}
        internal static IntPtr Find(IntPtr host){
            if(host==IntPtr.Zero)return IntPtr.Zero;
            var child=FindWindowEx(host,IntPtr.Zero,null,Title);
            if(child!=IntPtr.Zero)return child;
            var w=IntPtr.Zero;
            while((w=FindWindowEx(IntPtr.Zero,w,null,Title))!=IntPtr.Zero)if(GetWindow(w,4)==host)return w;
            return IntPtr.Zero;
        }
        internal static int? Score(IntPtr h){
            long value=h==IntPtr.Zero?0:GetProp(h,CheckKey).ToInt64();
            return value>=1&&value<=101?(int?)(value-1):null;
        }
        internal static int VerifiedFrames(IntPtr h){return h==IntPtr.Zero?0:GetProp(h,ChecksKey).ToInt32();}
        internal static bool LayeredWindow(IntPtr h){return h!=IntPtr.Zero&&(GetWindowLong(h,-20)&Layered)!=0;}
        internal static bool Matched(IntPtr h){return h!=IntPtr.Zero&&GetProp(h,Hint)==new IntPtr(1);}
        internal static bool Shown(IntPtr h){return h!=IntPtr.Zero&&IsWindowVisible(h);}
        internal static bool IsChild(IntPtr h,IntPtr parent){
            return h!=IntPtr.Zero&&parent!=IntPtr.Zero&&GetParent(h)==parent&&(GetWindowLong(h,-16)&Child)!=0&&
                (GetWindowLong(h,-20)&(Layered|NoActivate|8))==NoActivate;
        }
        internal static bool IsOwned(IntPtr h,IntPtr parent){
            return h!=IntPtr.Zero&&parent!=IntPtr.Zero&&GetWindow(h,4)==parent&&(GetWindowLong(h,-16)&(Child|Popup))==Popup&&
                (GetWindowLong(h,-20)&(NoActivate|0x80|8))==(NoActivate|0x80);
        }
        internal static Rectangle Bounds(IntPtr hwnd,IntPtr parent){
            Rect r;if(hwnd==IntPtr.Zero||!GetWindowRect(hwnd,out r))return Rectangle.Empty;
            var p=new Point(r.Left,r.Top);
            return ScreenToClient(parent,ref p)?new Rectangle(p.X,p.Y,r.Right-r.Left,r.Bottom-r.Top):Rectangle.Empty;
        }
        bool Present(Bitmap frame){
            IntPtr dc=CreateCompatibleDC(IntPtr.Zero),image=IntPtr.Zero,previous=IntPtr.Zero;
            if(dc==IntPtr.Zero)return false;
            try{
                image=frame.GetHbitmap(Color.FromArgb(0));previous=SelectObject(dc,image);
                if(previous==IntPtr.Zero)return false;
                var size=frame.Size;var origin=Point.Empty;var blend=new Blend{Alpha=255,Format=1};
                return UpdateLayeredWindow(Handle,IntPtr.Zero,IntPtr.Zero,ref size,dc,ref origin,0,ref blend,2);
            }finally{
                if(previous!=IntPtr.Zero)SelectObject(dc,previous);
                if(image!=IntPtr.Zero)DeleteObject(image);
                DeleteDC(dc);
            }
        }
        void Repaint(){
            InvalidateRect(Handle,IntPtr.Zero,false);UpdateWindow(Handle);
        }
        void PaintChild(){
            PaintStruct info;var dc=BeginPaint(Handle,out info);
            try{
                if(dc!=IntPtr.Zero&&canvas!=null){
                    using(var g=Graphics.FromHdc(dc))g.DrawImageUnscaled(canvas,0,0);
                    Painted++;
                }
            }finally{EndPaint(Handle,ref info);}
        }
        void PrepareFrame(Bitmap bitmap,Color background){
            if(canvas!=null)canvas.Dispose();
            canvas=new Bitmap(bitmap.Width,bitmap.Height,System.Drawing.Imaging.PixelFormat.Format32bppRgb);
            using(var g=Graphics.FromImage(canvas)){
                g.Clear(background);g.DrawImageUnscaled(bitmap,0,0);
            }
        }
        internal void Restart(){Detach();bound=IntPtr.Zero;active=false;}
        internal void UseOwned(bool opaque=false){
            Detach();Owned=true;solid=opaque;
        }
        internal bool ShowIn(IntPtr parent,Size client,Dock dock,Reading reading){
            var box=dock.Box;
            if(parent==IntPtr.Zero||box.IsEmpty||!new Rectangle(Point.Empty,client).Contains(box)||!Shown(parent)||PaintCheck.Cloaked(parent)){
                Detach();return false;
            }
            if(parent!=bound){Detach();bound=parent;Owned=Pref.PreferOwned;solid=false;}
            bool layered=Owned&&!solid;
            bool foreground=Host.GetForegroundWindow()==parent;
            bool resumed=foreground&&!active;active=foreground;
            var pt=box.Location;
            if(Owned&&!ClientToScreen(parent,ref pt)){Detach();return false;}
            if(Handle!=IntPtr.Zero&&GetParent(Handle)!=parent)Detach();
            bool fresh=Handle==IntPtr.Zero;
            if(fresh){
                CreateHandle(new CreateParams{Caption=Title,Parent=parent,Style=Owned?Popup:Child|ClipSiblings,
                    ExStyle=NoActivate|(Owned?0x80|(layered?Layered:0):4),X=pt.X,Y=pt.Y,Width=box.Width,Height=box.Height});
                if(!(Owned?IsOwned(Handle,parent):IsChild(Handle,parent))){Detach();return false;}
                Dirty=true;
                passes=0;
            }
            bool place=fresh||resumed||current.Box!=box||!Shown(Handle)||Bounds(Handle,parent)!=box||(!Owned&&GetTopWindow(parent)!=Handle);
            bool refresh=resumed||Dirty||current.Box.Size!=box.Size||current.Light!=dock.Light||current.Scale!=dock.Scale||current.Background!=dock.Background;
            if(refresh){
                using(var frame=PaintBar.Render(dock,reading,hot)){
                    check=new PaintCheck(frame,dock.Light);
                    if(layered){
                        if(!Present(frame)){Detach();return false;}
                    }else PrepareFrame(frame,dock.Background);
                }
                Dirty=false;
            }
            if(place){
                // SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_NOOWNERZORDER. Never use HWND_TOPMOST.
                uint flags=0x250;
                if(Owned&&!foreground)flags|=4;
                if(!SetWindowPos(Handle,IntPtr.Zero,pt.X,pt.Y,box.Width,box.Height,flags)){Detach();return false;}
            }
            if(!layered&&(place||refresh))Repaint();
            if(current.Matched!=dock.Matched||place)SetProp(Handle,Hint,new IntPtr(dock.Matched?1:2));
            if(current.Box!=box||fresh||resumed){
                failures=0;
                if(current.Box!=box||fresh){passes=0;RemoveProp(Handle,CheckKey);RemoveProp(Handle,ChecksKey);}
                nextCheck=DateTime.UtcNow.AddMilliseconds(180);
            }
            current=dock;
            if(foreground&&!refresh&&!Dragging&&check!=null&&DateTime.UtcNow>=nextCheck){
                int score=check.Inspect(Handle,parent,box);
                nextCheck=DateTime.UtcNow.AddMilliseconds(score<0?420:score>=65?(passes<3?320:2450):200);
                if(score<0||Host.GetForegroundWindow()!=parent)return true;
                SetProp(Handle,CheckKey,new IntPtr(score+1));
                if(score>=65){
                    failures=0;SetProp(Handle,ChecksKey,new IntPtr(++passes));return true;
                }
                failures++;
                if(!Owned&&failures>=2){UseOwned();return ShowIn(parent,client,dock,reading);}
                if(layered&&failures>=3){UseOwned(true);return ShowIn(parent,client,dock,reading);}
                // Re-present only our own surface while the host is in front.
                if(Owned)SetWindowPos(Handle,IntPtr.Zero,0,0,0,0,0x213);
                if(!layered)Repaint();else Dirty=true;
                if(solid)nextCheck=DateTime.UtcNow.AddMilliseconds(900);
            }
            return true;
        }
        protected override void WndProc(ref Message m){
            switch(m.Msg){
                case 0xF: if(!Owned||solid){PaintChild();return;}break;
                case 0x14: m.Result=new IntPtr(1);return;
                case 0x21: m.Result=new IntPtr(3);return; // MA_NOACTIVATE
                case 0x20: Cursor.Current=Cursors.Hand;m.Result=new IntPtr(1);return;
                case 0x201:
                    start=Cursor.Position.X;origin=current.Box.Left+current.Box.Width/2;SetCapture(Handle);
                    Dragging=GetCapture()==Handle;moved=false;return;
                case 0x2A3: hot=false;Dirty=true;return;
                case 0x200:
                    if(!hot){
                        var track=new Track{Size=Marshal.SizeOf(typeof(Track)),Flags=2,Window=Handle};
                        if(TrackMouseEvent(ref track)){hot=true;Dirty=true;}
                    }
                    if(Dragging&&current.Scale>0){
                        int dx=Cursor.Position.X-start;
                        if(moved||Math.Abs(dx)>4*current.Scale){
                            moved=Pref.Manual=true;Pref.Shift=(int)Math.Round((origin+dx-current.Center)/current.Scale);
                        }
                    }
                    return;
                case 0x202:
                    if(Dragging){Dragging=false;ReleaseCapture();if(moved)Save=true;else Edit=true;}
                    return;
                case 0x205:Menu=true;return;
                case 0x215:Dragging=false;break;
                case 0x82:RemoveProp(Handle,Hint);RemoveProp(Handle,CheckKey);RemoveProp(Handle,ChecksKey);Dragging=false;break;
            }
            base.WndProc(ref m);
        }
        internal void Detach(){
            if(Handle!=IntPtr.Zero)DestroyHandle();
            if(canvas!=null){canvas.Dispose();canvas=null;}
            current=new Dock();Dragging=hot=false;check=null;
        }
        public void Dispose(){Detach();}
    }
}
