using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Web.Script.Serialization;

namespace HandoffNative {
    internal static partial class Program {
        [System.Runtime.InteropServices.DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
        [System.Runtime.InteropServices.DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
        [System.Runtime.InteropServices.DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc,IntPtr obj);
        [System.Runtime.InteropServices.DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
        [System.Runtime.InteropServices.DllImport("gdi32.dll")] static extern int GetBitmapBits(IntPtr bitmap,int count,byte[] data);
        static int checks;
        static void Check(bool pass,string name){if(!pass)throw new InvalidOperationException(name);checks++;}
        static Reading Example(){return new Reading{source="estimate",turn=8,step=66,turnLimit=85,stepLimit=94,percentLimit=90,enabled=true,tokens=118200,window=258400,percent=45.7,count=2};}
        static int Test(){
            foreach(float scale in new[]{1f,1.25f,1.5f,1.75f,2f,2.5f,3f}){
                Func<int,int> px=n=>Dock.Px(n,scale);
                var size=new Size(px(1580),px(680));
                foreach(bool light in new[]{true,false})foreach(int left in new[]{20,280,680}){
                    int right=left+736;
                    var found=Anchor.Find(size,scale,delegate(int x,int y,int w,int h){
                        var result=new int[w*h];
                        for(int i=0;i<result.Length;i++){
                            bool inside=x+i%w>=px(left)&&x+i%w<px(right)&&y+i/w<size.Height-px(15);
                            result[i]=light?(inside?0xeeeeee:0xffffff):(inside?0x363636:0x181818);
                        }
                        return result;
                    });
                    Check(found.Width==px(right)-px(left)&&found.Left==px(left),"off-center composer");
                    Check(found.Gap==px(15)&&found.Light==light,"bottom margin and theme");
                    foreach(bool mini in new[]{true,false}){
                        var pref=new Position{Mini=mini};
                        var d=Dock.Layout(size,scale,pref,found);
                        var b=d.Box;
                        Check(d.Mini==mini&&d.Matched&&d.Light==light,"layout mode");
                        Check(Math.Abs(b.Left+b.Width/2-(px(left)+px(right))/2)<=1,"center");
                        Check(b.Top>=size.Height-found.Gap&&b.Bottom<=size.Height-px(2),"input and resize border clear");
                        Check(b.Width==px(mini?196:326)&&b.Height<=px(13),"correct size");
                        pref.Manual=true;
                        pref.Shift=10;
                        Check(Dock.Layout(size,scale,pref,found).Box.Left==b.Left+px(10),"relative offset");
                        foreach(int shift in new[]{Int32.MinValue,Int32.MaxValue}){
                            pref.Shift=shift;
                            b=Dock.Layout(size,scale,pref,found).Box;
                            Check(b.Left>=found.Left&&b.Right<=found.Left+found.Width,"drag clamped");
                        }
                    }
                }
                // Exercise the exact GDI line reader on an in-memory surface with a side pane,
                // border, a broken upper row and the composer controls above a clean margin.
                using(var fixture=new Bitmap(size.Width,px(120)))using(var g=Graphics.FromImage(fixture)){
                    int bottom=fixture.Height-px(15);
                    g.Clear(Color.FromArgb(24,24,24));
                    using(var b=new SolidBrush(Color.FromArgb(54,54,54)))g.FillRectangle(b,px(346),px(12),px(736),bottom-px(12));
                    g.FillRectangle(Brushes.White,px(690),fixture.Height-px(54),px(8),1);
                    g.FillRectangle(Brushes.DimGray,0,fixture.Height-1,fixture.Width,1);
                    g.FillRectangle(Brushes.DimGray,px(1200),0,px(380),fixture.Height);
                    g.Flush();
                    var dc=CreateCompatibleDC(IntPtr.Zero);var hb=fixture.GetHbitmap();var prev=SelectObject(dc,hb);
                    try{
                        var a=Anchor.FromDc(dc,fixture.Size,scale);
                        Check(a.Left==px(346)&&a.Width==px(736)&&a.Gap==px(15)&&!a.Light,"GDI margin and alternate row");
                    }finally{SelectObject(dc,prev);DeleteObject(hb);DeleteDC(dc);}
                }
                var pos=new Position();
                Check(Dock.Layout(new Size(px(290),px(450)),scale,pos,new Anchor()).Mini,"narrow");
                Check(Dock.Layout(new Size(px(160),px(450)),scale,pos,new Anchor()).Box.IsEmpty,"too narrow");
                var shortGap=new Anchor{Width=px(580),Left=px(120),Gap=px(9)};
                Check(Dock.Layout(size,scale,pos,shortGap).Box.IsEmpty,"insufficient gap");
                Check(Anchor.Find(size,scale,(x,y,w,h)=>new int[w*h]).Width==0,"no false positive on flat page");
                var fallback=Dock.Layout(size,scale,pos,new Anchor());
                Check(!fallback.Matched&&new Rectangle(Point.Empty,size).Contains(fallback.Box),"bounded fallback");
                foreach(bool pale in new[]{true,false})foreach(bool small in new[]{true,false}){
                    var testDock=Dock.Layout(size,scale,new Position{Mini=small,Light=pale},new Anchor());
                    using(var lettering=PaintBar.Render(testDock,Example(),false))
                    using(var screen=new Bitmap(lettering.Width,lettering.Height,System.Drawing.Imaging.PixelFormat.Format32bppRgb)){
                        var checker=new PaintCheck(lettering,pale);
                        using(var g=Graphics.FromImage(screen))g.Clear(pale?Color.White:Color.FromArgb(24,24,24));
                        Check(checker.Score(screen)==0,"empty background must fail");
                        using(var g=Graphics.FromImage(screen))g.DrawImageUnscaled(lettering,0,0);
                        Check(checker.Score(screen)>=90,"glyphs confirmed");
                        using(var g=Graphics.FromImage(screen))g.Clear(pale?Color.Black:Color.White);
                        Check(checker.Score(screen)==0,"uniform wrong theme must fail");
                    }
                }
                var reading=Example();
                using(var bmp=PaintBar.Render(fallback,reading,false)){
                    int ink=0;
                    for(int x=0;x<bmp.Width;x++)for(int y=0;y<bmp.Height;y++)if(bmp.GetPixel(x,y).A>=80)ink++;
                    Check(ink>100&&ink<bmp.Width*bmp.Height/2,"transparent with text");
                    var native=bmp.GetHbitmap(Color.FromArgb(0));
                    try{
                        var pixels=new byte[bmp.Width*bmp.Height*4];
                        Check(GetBitmapBits(native,pixels.Length,pixels)==pixels.Length,"native stride");
                        int faint=0,opaque=0;
                        for(int i=3;i<pixels.Length;i+=4){
                            if(pixels[i]<=2)faint++;
                            if(pixels[i]>128)opaque++;
                        }
                        Check(faint>bmp.Width*bmp.Height/2&&opaque>60,"native bitmap retains alpha");
                    }finally{DeleteObject(native);}
                }
            }
            var baseSize=new Size(970,261);
            var original=new Anchor{Left=94,Width=734,Gap=15};
            var box=Dock.Layout(baseSize,1,new Position(),original);
            Check(box.Box==new Rectangle(298,246,326,13),"reference geometry");
            Check(!box.Box.IntersectsWith(new Rectangle(93,148,736,98)),"no overlap with controls");
            var stress=Example();stress.step=999999;stress.stepLimit=1000000;stress.percent=100.5;
            foreach(bool mini in new[]{true,false})foreach(bool hover in new[]{true,false})foreach(string source in new[]{"hooks","estimate","unavailable","pending"}){
                stress.source=source;
                var shape=Dock.Layout(baseSize,1,new Position{Mini=mini},original);
                using(var image=PaintBar.Render(shape,stress,hover))Check(image.Size==shape.Box.Size,"hover and limit rendering");
            }
            var old=new JavaScriptSerializer().Deserialize<Position>("{\"Inside\":false,\"X\":707,\"Y\":-46,\"Mini\":true}");
            Check(old.Mini&&!old.Manual&&old.Shift==0,"legacy preferences");
            Console.WriteLine("layout checks: "+checks);return 0;
        }
        // Optional offline input: --sample image.png client-bottom-y output.png [scale].
        static int Sample(string[] args){
            using(var bmp=new Bitmap(args[1])){
                var client=new Size(bmp.Width,Int32.Parse(args[2]));
                float scale=args.Length>4?Single.Parse(args[4],System.Globalization.CultureInfo.InvariantCulture):1;
                var found=Anchor.Find(client,scale,delegate(int x,int y,int w,int h){
                    var data=new int[w*h];
                    for(int i=0;i<data.Length;i++)data[i]=bmp.GetPixel(x+i%w,y+i/w).ToArgb();
                    return data;
                });
                var dock=Dock.Layout(client,scale,new Position(),found);
                Check(dock.Matched&&!dock.Box.IsEmpty,"composer not found");
                Console.WriteLine("input "+found.Left+".."+(found.Left+found.Width)+", gap "+found.Gap+", strip "+dock.Box);
                using(var strip=PaintBar.Render(dock,Example(),false)){
                    var check=new PaintCheck(strip,dock.Light);
                    using(var original=bmp.Clone(dock.Box,PixelFormat.Format32bppRgb))Console.WriteLine("source glyph match: "+check.Score(original));
                    using(var g=Graphics.FromImage(bmp))g.DrawImageUnscaled(strip,dock.Box.Location);
                    using(var sample=bmp.Clone(dock.Box,PixelFormat.Format32bppRgb))Console.WriteLine("simulated glyph match: "+check.Score(sample));
                }
                bmp.Save(args[3],ImageFormat.Png);
            }
            return 0;
        }
        sealed class Fixture:Form {protected override bool ShowWithoutActivation{get{return true;}}}
        [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window,int command);
        // A separate owner process exits when its test pipe closes. Never touch the real Codex window.
        static int TestOwner(){
            using(var owner=new Fixture{Opacity=0,ShowInTaskbar=false,StartPosition=FormStartPosition.Manual,
                Bounds=new Rectangle(-12000,0,950,480),FormBorderStyle=FormBorderStyle.None}){
                owner.Shown+=async delegate {
                    Console.WriteLine(owner.Handle.ToInt64());
                    await Task.WhenAny(Task.Run(()=>Console.OpenStandardInput().ReadByte()),Task.Delay(15000));
                    owner.Close();
                };
                Application.Run(owner);
            }
            return 0;
        }
        static bool PumpUntil(Func<bool> done){
            var clock=Stopwatch.StartNew();
            while(clock.ElapsedMilliseconds<5000){
                Application.DoEvents();if(done())return true;
                System.Threading.Thread.Sleep(15);
            }
            return false;
        }
        static void RestartTest(){
            IntPtr window=IntPtr.Zero;
            var start=new ProcessStartInfo(Application.ExecutablePath,"--test-owner"){
                UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true,RedirectStandardOutput=true};
            using(var bar=new Strip(()=>window,()=>Task.FromResult(Example()),new Position{PreferOwned=true})){
                for(int round=0;round<2;round++)using(var owner=Process.Start(start)){
                    try{
                        var input=owner.StandardOutput.ReadLineAsync();
                        Check(PumpUntil(()=>input.IsCompleted),"external owner started");
                        window=new IntPtr(Int64.Parse(input.Result));
                        Check(PumpUntil(()=>InlineWindow.IsOwned(InlineWindow.Find(window),window)),"auto-attach to external owner");
                        var h=InlineWindow.Find(window);
                        Check(InlineWindow.Shown(h)&&InlineWindow.LayeredWindow(h),"transparent layer restored");
                        owner.StandardInput.Close();
                        Check(PumpUntil(()=>owner.HasExited)&&owner.ExitCode==0,"external owner closed");
                        window=IntPtr.Zero;
                        Check(PumpUntil(()=>!InlineWindow.Shown(h)),"no orphaned layer between launches");
                    }finally{owner.StandardInput.Close();}
                }
            }
            bool stopped=false;
            using(var bar=new Strip(()=>window,()=>Task.FromResult(Example()),new Position{PreferOwned=true}))
            using(var owner=Process.Start(start)){
                try{
                    bar.ThreadExit+=delegate{stopped=true;};
                    var input=owner.StandardOutput.ReadLineAsync();
                    Check(PumpUntil(()=>input.IsCompleted),"exit test owner started");
                    window=new IntPtr(Int64.Parse(input.Result));
                    Check(PumpUntil(()=>InlineWindow.IsOwned(InlineWindow.Find(window),window)),"exit test attached");
                    owner.StandardInput.Close();
                    Check(PumpUntil(()=>owner.HasExited),"exit test owner closed");
                    window=IntPtr.Zero;
                    Check(PumpUntil(()=>stopped),"bar exits after owner disappears");
                }finally{owner.StandardInput.Close();}
            }
            stopped=false;
            using(var bar=new Strip(()=>IntPtr.Zero,()=>Task.FromResult(Example()),new Position(),()=>false,120)){
                bar.ThreadExit+=delegate{stopped=true;};
                Check(PumpUntil(()=>stopped),"launch cancelled before first window");
            }
            stopped=false;
            using(var bar=new Strip(()=>IntPtr.Zero,()=>Task.FromResult(Example()),new Position(),()=>true,100,350)){
                bar.ThreadExit+=delegate{stopped=true;};
                Check(PumpUntil(()=>stopped),"no indefinite background process during startup");
            }
            stopped=false;
            using(var test=new Fixture{Opacity=0,ShowInTaskbar=false,StartPosition=FormStartPosition.Manual,
                Bounds=new Rectangle(-12000,0,950,480),FormBorderStyle=FormBorderStyle.None})
            using(var bar=new Strip(()=>test.Visible?test.Handle:IntPtr.Zero,()=>Task.FromResult(Example()),
                    new Position{PreferOwned=true},()=>true,180,4000)){
                bar.ThreadExit+=delegate{stopped=true;};
                var delay=Stopwatch.StartNew();
                Check(PumpUntil(()=>delay.ElapsedMilliseconds>450)&&!stopped,"wait for the first window");
                test.Show();
                Check(PumpUntil(()=>InlineWindow.Shown(InlineWindow.Find(test.Handle))),"attach after delayed startup");
                ShowWindow(test.Handle,7); // SW_SHOWMINNOACTIVE
                Check(PumpUntil(()=>test.WindowState==FormWindowState.Minimized&&InlineWindow.Find(test.Handle)==IntPtr.Zero),"hide on minimize");
                delay.Restart();
                Check(PumpUntil(()=>delay.ElapsedMilliseconds>800)&&!stopped,"minimize keeps the session alive");
                ShowWindow(test.Handle,4); // SW_SHOWNOACTIVATE
                Check(PumpUntil(()=>InlineWindow.Shown(InlineWindow.Find(test.Handle))),"restore after minimize");
                test.Close();
                Check(PumpUntil(()=>stopped),"exit on final close after restore");
            }
        }
        static int UiTest(string file){
            var pref=new Position();var reading=Example();
            using(var target=new Fixture{ShowInTaskbar=false,Opacity=0,StartPosition=FormStartPosition.Manual,
                Bounds=new Rectangle(40,60,960,480),FormBorderStyle=FormBorderStyle.None})
            using(var bar=new InlineWindow(pref))using(var meter=new Meter()) {
                target.Show();Application.DoEvents();
                Size size;float scale;
                Check(Host.Measure(target.Handle,out size,out scale),"measure window");
                var dock=Dock.Layout(size,scale,pref,new Anchor());
                Check(bar.ShowIn(target.Handle,size,dock,reading),"attach subordinate window");
                Application.DoEvents();
                Check(InlineWindow.IsChild(bar.Handle,target.Handle),"WS_CHILD, no topmost or activate");
                Check(bar.Painted>0,"handled WM_PAINT");
                Check(InlineWindow.Shown(bar.Handle)&&InlineWindow.Find(target.Handle)==bar.Handle,"visible inline window");
                Check(InlineWindow.Bounds(bar.Handle,target.Handle)==dock.Box,"position");
                target.Left+=54;target.Top+=38;Application.DoEvents();
                Check(InlineWindow.Bounds(bar.Handle,target.Handle)==dock.Box,"follows without timer");
                target.Width+=240;target.Height+=50;Application.DoEvents();
                Check(Host.Measure(target.Handle,out size,out scale),"remeasure");
                var a=new Anchor{Left=38,Width=580,Gap=Dock.Px(15,scale)};
                dock=Dock.Layout(size,scale,pref,a);
                Check(bar.ShowIn(target.Handle,size,dock,reading),"resize");
                Check(InlineWindow.Bounds(bar.Handle,target.Handle)==dock.Box&&InlineWindow.Matched(bar.Handle),"reposition after resize");
                target.Hide();Application.DoEvents();
                Check(!InlineWindow.Shown(bar.Handle),"automatically hidden by parent");
                target.Show();Application.DoEvents();
                Check(InlineWindow.Shown(bar.Handle),"automatically restored with parent");
                Check(Host.GetForegroundWindow()!=bar.Handle,"no activation");
                Check(!bar.ShowIn(IntPtr.Zero,size,dock,reading)&&bar.Handle==IntPtr.Zero,"no unparented fallback");
                Check(bar.ShowIn(target.Handle,size,dock,reading),"recreate");
                target.Left=-12000;Application.DoEvents();
                bar.UseOwned();
                Check(bar.ShowIn(target.Handle,size,dock,reading),"owned fallback");
                Check(InlineWindow.IsOwned(bar.Handle,target.Handle)&&InlineWindow.Find(target.Handle)==bar.Handle,"verify owner and flags");
                Check(InlineWindow.Bounds(bar.Handle,target.Handle)==dock.Box,"visible area constrained to client");
                target.Left+=28;target.Top+=22;Application.DoEvents();
                Check(bar.ShowIn(target.Handle,size,dock,reading)&&InlineWindow.Bounds(bar.Handle,target.Handle)==dock.Box,"owned follows");
                Check(Host.GetForegroundWindow()!=bar.Handle,"no owned activation");
                Check(InlineWindow.LayeredWindow(bar.Handle),"alpha fallback");
                bar.UseOwned(true);int before=bar.Painted;
                Check(bar.ShowIn(target.Handle,size,dock,reading),"solid fallback");
                Check(InlineWindow.IsOwned(bar.Handle,target.Handle)&&!InlineWindow.LayeredWindow(bar.Handle),"solid fallback flags");
                Check(InlineWindow.Bounds(bar.Handle,target.Handle)==dock.Box&&bar.Painted>before,"solid fallback paint and bounds");
                bar.Detach();Check(InlineWindow.Find(target.Handle)==IntPtr.Zero,"remove owned fallback");
                pref.PreferOwned=true;bar.Restart();
                Check(bar.ShowIn(target.Handle,size,dock,reading)&&InlineWindow.IsOwned(bar.Handle,target.Handle),"known compositor preference");
                pref.PreferOwned=false;bar.Restart();
                Check(bar.ShowIn(target.Handle,size,dock,reading)&&InlineWindow.IsChild(bar.Handle,target.Handle),"restore child");
                bar.Detach();
                using(var second=new InlineWindow(pref)){
                    Check(second.ShowIn(target.Handle,size,dock,reading),"new child");
                    target.Close();Application.DoEvents();
                    Check(second.Handle==IntPtr.Zero,"destroyed child with parent");
                }

                using(var opt=new Options(reading,pref,meter)){
                    Check(!opt.ShowInTaskbar,"settings do not add a taskbar button");
                    opt.Opacity=0;opt.ShowInTaskbar=false;
                    opt.Show();Application.DoEvents();opt.PerformLayout();
                    using(var bmp=new Bitmap(opt.Width,opt.Height)){
                        opt.DrawToBitmap(bmp,new Rectangle(0,0,opt.Width,opt.Height));
                        if(file!=null)bmp.Save(file,ImageFormat.Png);
                    }
                }
            }
            RestartTest();
            Console.WriteLine("child window checks: "+checks+" + settings render");return 0;
        }
    }
}
