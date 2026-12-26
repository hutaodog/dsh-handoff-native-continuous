using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

namespace HandoffNative {
    // IsWindowVisible only reports styles. Check the glyphs in the bar's *own* display area.
    // Only the generated alpha mask and the result survive the check. Never persist captured pixels.
    internal sealed class PaintCheck {
        readonly int[] mask;
        readonly Size size;
        readonly bool light;
        [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point p);
        [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h,uint type);
        [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);
        [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr h,IntPtr dc);
        [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h,ref Point point);
        [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
        [DllImport("gdi32.dll")] static extern bool BitBlt(IntPtr dst,int x,int y,int width,int height,IntPtr src,int sx,int sy,uint op);
        [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h,int a,out int attr,int len);

        internal PaintCheck(Bitmap image,bool lightTheme){
            size=image.Size;light=lightTheme;mask=Pixels(image,PixelFormat.Format32bppPArgb);
        }
        static int[] Pixels(Bitmap bmp,PixelFormat format){
            var data=bmp.LockBits(new Rectangle(Point.Empty,bmp.Size),ImageLockMode.ReadOnly,format);
            try{
                int[] colors=new int[bmp.Width*bmp.Height];
                for(int y=0;y<bmp.Height;y++)Marshal.Copy(IntPtr.Add(data.Scan0,y*data.Stride),colors,y*bmp.Width,bmp.Width);
                return colors;
            }finally{bmp.UnlockBits(data);}
        }
        static int Luma(int c){return (((c>>16)&255)*54+((c>>8)&255)*183+(c&255)*19)>>8;}
        // Compare bright/dark strokes to the actual adjacent background. Ignore antialiased edges.
        internal int Score(Bitmap drawn){
            if(drawn.Size!=size)return -1;
            var pixels=Pixels(drawn,PixelFormat.Format32bppRgb);
            try{
                long bg=0;int spaces=0,ink=0,hits=0,noise=0;
                for(int i=0;i<mask.Length;i++)if((mask[i]>>24&255)<=3){bg+=Luma(pixels[i]);spaces++;}
                if(spaces<12)return -1;
                int baseValue=(int)(bg/spaces);
                for(int i=0;i<mask.Length;i++){
                    int alpha=(mask[i]>>24)&255,actual=Luma(pixels[i]);
                    if(alpha<=3&&Math.Abs(actual-baseValue)>35)noise++;
                    if(alpha<130)continue;
                    int expected=Luma(mask[i])+baseValue*(255-alpha)/255;
                    if(Math.Abs(expected-baseValue)<32)continue;
                    ink++;
                    if((light?baseValue-actual:actual-baseValue)>22&&Math.Abs(expected-actual)<52)hits++;
                }
                if(ink<12)return 0;
                return Math.Max(0,100*hits/ink-100*noise/spaces);
            }finally{Array.Clear(pixels,0,pixels.Length);}
        }
        internal static bool Cloaked(IntPtr host){
            int hidden;
            return IsIconic(host)||(DwmGetWindowAttribute(host,14,out hidden,4)==0&&hidden!=0);
        }
        internal int Inspect(IntPtr bar,IntPtr host,Rectangle box){
            if(box.Size!=size||!InlineWindow.Shown(bar)||Cloaked(host)||!InlineWindow.Shown(host))return -1;
            var top=box.Location;
            if(!ClientToScreen(host,ref top)||InlineWindow.Bounds(bar,host)!=box)return -1;
            // Refuse to score hidden pixels, including when another window blocks the app.
            for(int k=0;k<=8;k++){
                int x=top.X+2+(size.Width-5)*k/8;
                foreach(int y in new[]{top.Y+2,top.Y+size.Height-3}){
                    var h=WindowFromPoint(new Point(x,y));
                    if(h!=bar&&GetAncestor(h,2)!=host)return -1;
                }
                var above=WindowFromPoint(new Point(x,top.Y-3));
                if(GetAncestor(above,2)!=host)return -1;
            }
            using(var view=new Bitmap(size.Width,size.Height,PixelFormat.Format32bppRgb)){
                var display=GetDC(IntPtr.Zero);if(display==IntPtr.Zero)return -1;
                try{
                    using(var g=Graphics.FromImage(view)){
                        var dst=g.GetHdc();
                        try{
                            // CAPTUREBLT includes per-pixel alpha windows in the composited output.
                            if(!BitBlt(dst,0,0,size.Width,size.Height,display,top.X,top.Y,0x40CC0020))return -1;
                        }finally{g.ReleaseHdc(dst);}
                    }
                }finally{ReleaseDC(IntPtr.Zero,display);}
                return Score(view);
            }
        }
    }
}
