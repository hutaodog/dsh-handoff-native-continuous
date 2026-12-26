using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

namespace HandoffNative {
    // A geometry hint, in client pixels. Retain only matched bounds and background luminance.
    internal struct Anchor {
        internal int Left,Width,Gap,Background;
        internal bool Light;
        internal static string LastScan="waiting";
        [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr hwnd);
        [DllImport("user32.dll")] static extern IntPtr GetDCEx(IntPtr hwnd,IntPtr region,uint flags);
        [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr hwnd,ref Point pt);
        [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point pt);
        [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd,uint flags);
        [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr hwnd,IntPtr dc);
        [DllImport("gdi32.dll")] static extern bool BitBlt(IntPtr dst,int x,int y,int w,int h,IntPtr src,int a,int b,uint rop);

        static int Diff(int a,int b) {
            return Math.Max(Math.Abs((a&255)-(b&255)),Math.Max(Math.Abs(((a>>8)&255)-((b>>8)&255)),Math.Abs(((a>>16)&255)-((b>>16)&255))));
        }
        static int[] Line(IntPtr dc,int x,int y,int w,int h){
            using(var line=new Bitmap(w,h,PixelFormat.Format32bppRgb)){
                using(var g=Graphics.FromImage(line)){
                    var dst=g.GetHdc();
                    try{if(!BitBlt(dst,0,0,w,h,dc,x,y,0x00CC0020))return null;}
                    finally{g.ReleaseHdc(dst);}
                }
                var data=line.LockBits(new Rectangle(0,0,w,h),ImageLockMode.ReadOnly,PixelFormat.Format32bppRgb);
                try{var pixels=new int[w*h];Marshal.Copy(data.Scan0,pixels,0,pixels.Length);return pixels;}
                finally{line.UnlockBits(data);}
            }
        }
        internal static Anchor Measure(IntPtr window,Size client,float scale){
            LastScan="invalid";
            if(window==IntPtr.Zero||client.Width>32768||client.Height<100*scale)return new Anchor();
            bool foreground=window==Host.GetForegroundWindow();
            Point offset=Point.Empty;
            if(!ClientToScreen(window,ref offset))return new Anchor();
            // The window can be visible on a second monitor while the user works elsewhere.
            Func<int,int,bool> belongs=(x,y)=>GetAncestor(WindowFromPoint(new Point(x+offset.X,y+offset.Y)),2)==window;
            int row=client.Height-Dock.Px(54,scale);
            LastScan="obscured";
            if(!foreground&&(!belongs(client.Width/4,row)||!belongs(client.Width/2,row)||!belongs(client.Width*3/4,row)))return new Anchor();
            LastScan="unmatched";
            var dc=GetDCEx(window,IntPtr.Zero,0x12); // DCX_CACHE | DCX_CLIPSIBLINGS
            if(dc!=IntPtr.Zero){
                try{
                    var direct=FromDc(dc,client,scale);
                    if(direct.Width>0){LastScan="client";return direct;}
                }finally{ReleaseDC(window,dc);}
            }
            // GPU-composited content may be missing from the client DC. Sample only the same
            // one-pixel lines over the exposed parts of this window. Do not capture other apps.
            var display=GetDC(IntPtr.Zero);
            if(display==IntPtr.Zero)return new Anchor();
            try{
                var composed=Find(client,scale,delegate(int x,int y,int w,int h){
                    if(w==1){
                        if(!belongs(x,y)||!belongs(x,y+h/2)||!belongs(x,y+h-2))return null;
                        return Line(display,x+offset.X,y+offset.Y,w,h);
                    }
                    int[] colors=new int[w];
                    int block=Dock.Px(48,scale);
                    for(int lo=0;lo<w;){
                        int hi=lo;
                        while(hi<w){
                            int next=Math.Min(hi+block,w);
                            if(!belongs(x+hi,y)||!belongs(x+next-1,y))break;
                            hi=next;
                        }
                        if(hi>lo){
                            var visible=Line(display,x+lo+offset.X,y+offset.Y,hi-lo,1);
                            if(visible!=null)Array.Copy(visible,0,colors,lo,hi-lo);
                        }
                        lo=hi+block;
                    }
                    return colors;
                });
                if(composed.Width>0)LastScan="composite";
                return composed;
            }finally{ReleaseDC(IntPtr.Zero,display);}
        }
        internal static Anchor FromDc(IntPtr dc,Size client,float scale){
            return Find(client,scale,(x,y,w,h)=>Line(dc,x,y,w,h));
        }
        // Locate a wide flat row with two matching margins and a horizontal bottom edge.
        // The two vertical probes are in the margins reserved by Dock.Layout, never over our child.
        internal static Anchor Find(Size client,float scale,Func<int,int,int,int,int[]> read){
            Func<int,int> px=n=>Dock.Px(n,scale);
            int width=client.Width,bottom=client.Height;
            if(width<px(232)||bottom<px(100))return new Anchor();
            int margin=px(8),inset=px(25),length=px(32);
            foreach(int up in new[]{54,50,56,48,21}){
                int[] row=read(0,bottom-px(up),width,1);
                if(row==null)break;
                var best=new Anchor();
                for(int start=0,end;start<width;start=end){
                    int fill=row[start];end=start+1;
                    while(end<width&&Diff(row[end],fill)<=2)end++;
                    int span=end-start;
                    if(span<px(226)||span>px(1200)||start<margin||end+margin>width||span<=best.Width)continue;
                    int bg=row[start-margin];
                    if(Diff(bg,row[end+margin-1])>6||Diff(bg,fill)<7)continue;
                    int[] a=read(start+inset,bottom-length,1,length), b=read(end-1-inset,bottom-length,1,length);
                    if(a==null||b==null)continue;
                    int gap=0;
                    for(int j=length-1;j>=0&&Diff(a[j],bg)<=4&&Diff(b[j],bg)<=4;j--)gap++;
                    // A one-pixel frame at the window bottom can differ from the page color.
                    if(gap==0){
                        int j=length-1;
                        while(j>=length-px(3)&&Diff(a[j],bg)>4&&Diff(b[j],bg)>4)j--;
                        while(j>=0&&Diff(a[j],bg)<=4&&Diff(b[j],bg)<=4)j--;
                        gap=length-1-j;
                    }
                    if(gap<px(8)||gap>px(26))continue;
                    int k=length-gap-px(3);
                    if(k<0||Diff(a[k],fill)>6||Diff(b[k],fill)>6)continue;
                    best=new Anchor{Left=start,Width=span,Gap=gap,Background=bg,Light=(((bg>>8)&255)>145)};
                }
                if(best.Width>0)return best;
            }
            return new Anchor();
        }
    }
}
