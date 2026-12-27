using System;
using System.Diagnostics;
using System.Threading.Tasks;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Threading;
using System.Windows.Forms;
using System.Web.Script.Serialization;
using Timer=System.Windows.Forms.Timer;

namespace HandoffNative {
    internal sealed class Strip:ApplicationContext {
        readonly Timer timer=new Timer();
        readonly ContextMenuStrip menu=new ContextMenuStrip();
        readonly Meter meter=new Meter();
        readonly Position pos;
        readonly Func<IntPtr> locate;
        readonly Func<Task<Reading>> sample;
        readonly int closeDelayMs,startupLimitMs;
        readonly Func<bool> launching;
        readonly Stopwatch missing=Stopwatch.StartNew();
        readonly InlineWindow line;
        Reading state=new Reading{source="loading"};
        bool editing,disposed,wasForeground,seenHost,stopping;
        Options options;
        DateTime next,align,hidden;
        IntPtr host;
        Size client;
        float scale;
        Anchor anchor;
        internal Strip():this(Host.Target,null,Position.Load(),Host.Launching){}
        internal Strip(Func<IntPtr> window,Func<Task<Reading>> reader,Position settings,
                       Func<bool> starting=null,int closeDelay=900,int startupLimit=45000){
            locate=window;sample=reader;pos=settings;launching=starting;closeDelayMs=closeDelay;startupLimitMs=startupLimit;
            line=new InlineWindow(pos);
            menu.Font=new Font("Microsoft YaHei UI",9f);
            menu.Items.Add("压缩状态和设置…",null,delegate {Edit();});
            menu.Items.Add("重新对齐输入框",null,delegate {pos.Shift=0;pos.Manual=false;anchor=new Anchor();align=DateTime.MinValue;SaveVisual();});
            var compat=new ToolStripMenuItem("优先使用兼容显示层"){Checked=pos.PreferOwned,CheckOnClick=true};
            compat.Click+=delegate{pos.PreferOwned=compat.Checked;line.Restart();SaveVisual();};
            menu.Items.Add(compat);
            menu.Items.Add("切换精简模式",null,delegate {pos.Mini=!pos.Mini;SaveVisual();});
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("退出状态条",null,delegate {Shutdown();});
            timer.Interval=100;timer.Tick+=Tick;timer.Start();hidden=DateTime.UtcNow;
        }
        void SaveVisual(){try {pos.Save();}catch(IOException){}catch(UnauthorizedAccessException){} line.Dirty=true;}
        void Shutdown(){
            if(stopping||disposed)return;
            stopping=true;timer.Stop();
            menu.Close();
            if(options!=null&&!options.IsDisposed)options.Close();
            line.Detach();
            ExitThread();
        }
        async void Edit(){
            if(editing||disposed||stopping)return;
            editing=true;menu.Close();
            try {
                while(meter.Busy&&!disposed&&!stopping)await Task.Delay(60);
                if(disposed||stopping||host==IntPtr.Zero)return;
                state=await meter.Call(new {action="status"});
                if(disposed||stopping||host==IntPtr.Zero)return;
                using(options=new Options(state,pos,meter))options.ShowDialog();
            } finally {options=null;editing=false;next=align=DateTime.MinValue;line.Dirty=true;}
        }
        void Clear(){
            if(host!=IntPtr.Zero){
                line.Restart();host=IntPtr.Zero;hidden=DateTime.UtcNow;wasForeground=false;
                state=new Reading{source="loading"};next=DateTime.MinValue;
            }
            timer.Interval=650;
            if(!meter.Busy&&(DateTime.UtcNow-hidden).TotalSeconds>30)meter.Dispose();
        }
        void RefreshLine(){
            // During initial route sync, show a placeholder only under a detected composer.
            if((state.source=="idle"||state.source=="loading")&&anchor.Width==0){line.Detach();return;}
            var dock=Dock.Layout(client,scale,pos,anchor);
            if(!line.ShowIn(host,client,dock,state)&&!dock.Box.IsEmpty)timer.Interval=1600;
        }
        async void Tick(object sender,EventArgs e){
            if(disposed||stopping)return;
            if(Program.Stop!=null&&Program.Stop.WaitOne(0)){Shutdown();return;}
            // A minimized or temporarily unmeasurable window still belongs to a live app.
            // Check before menus and dialogs so they cannot keep us running after close.
            IntPtr target=locate();Size size;float dpi;
            if(target==IntPtr.Zero){
                if(!missing.IsRunning)missing.Restart();
                Clear();timer.Interval=200;
                if(menu.Visible)menu.Close();
                long elapsed=missing.ElapsedMilliseconds;
                if(seenHost ? elapsed>=closeDelayMs : elapsed>=startupLimitMs ||
                   (elapsed>=closeDelayMs&&launching!=null&&!launching()))Shutdown();
                return;
            }
            seenHost=true;if(missing.IsRunning)missing.Reset();
            if(editing||menu.Visible){
                if(line.Owned&&line.Handle!=IntPtr.Zero&&(!InlineWindow.Shown(host)||PaintCheck.Cloaked(host)||
                    InlineWindow.Bounds(line.Handle,host)!=Dock.Layout(client,scale,pos,anchor).Box))line.Detach();
                return;
            }
            if(line.Edit){line.Edit=false;Edit();return;}
            if(line.Menu){line.Menu=false;menu.Show(Cursor.Position);return;}
            if(line.Save){line.Save=false;SaveVisual();}
            if(!Host.Measure(target,out size,out dpi)){Clear();return;}
            var now=DateTime.UtcNow;
            bool foreground=target==Host.GetForegroundWindow();
            timer.Interval=line.Dragging?25:line.Owned?(foreground?32:95):foreground?110:350;
            if(target!=host||client!=size||scale!=dpi){
                if(target!=host){Clear();host=target;next=DateTime.MinValue;timer.Interval=125;}
                client=size;scale=dpi;anchor=new Anchor();align=DateTime.MinValue;
            }
            try{
                if(foreground&&!wasForeground)align=DateTime.MinValue;
                wasForeground=foreground;
                if(now>=align&&(foreground||anchor.Width==0)&&!line.Dragging){
                    align=now.AddMilliseconds(foreground?650:5000);
                    var match=Anchor.Measure(target,client,scale);
                    // Keep the last good location through transient occlusion and redraws.
                    // A new parent, size or DPI already invalidates it above.
                    if(match.Width>0||(state.source=="idle"&&foreground&&Anchor.LastScan=="unmatched"))anchor=match;
                }
                RefreshLine();
                if(now<next||meter.Busy||line.Dragging)return;
                next=now.AddMilliseconds(foreground?900:2400);
                var updated=await (sample==null?meter.Call(new {action="status"}):sample());
                if(disposed||stopping||host!=target||editing)return;
                if(updated.source=="loading")next=DateTime.MinValue;
                line.Dirty|=state.Usage!=updated.Usage||state.Tag!=updated.Tag||state.turn!=updated.turn||state.step!=updated.step||
                    state.tokens!=updated.tokens||state.window!=updated.window||state.count!=updated.count||state.level!=updated.level||state.enabled!=updated.enabled||state.turnLimit!=updated.turnLimit||
                    state.stepLimit!=updated.stepLimit||state.percentLimit!=updated.percentLimit||
                    state.retries!=updated.retries||state.relayGuardAt!=updated.relayGuardAt;
                state=updated;
                RefreshLine();
            }catch(System.ComponentModel.Win32Exception){Clear();}
            catch(ExternalException){Clear();}
            catch(InvalidOperationException){Clear();}
        }
        protected override void Dispose(bool disposing){
            if(disposing&&!disposed){disposed=true;timer.Dispose();line.Dispose();menu.Dispose();meter.Dispose();}
            base.Dispose(disposing);
        }
    }

    internal static partial class Program {
        internal static readonly string Root=AppDomain.CurrentDomain.BaseDirectory;
        internal static readonly string Config=Path.Combine(Root,"position.json");
        internal const string Link="Codex 压缩状态条.lnk";
        internal static EventWaitHandle Stop;
        internal static bool StartWithCodex{get{return Startup.Enabled;}}
        static bool LegacyLogin{get{return File.Exists(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Startup),Link));}}
        static int Probe(string file){
            IntPtr target=Host.MainWindow();Size size;float scale;
            bool visible=Host.Measure(target,out size,out scale);
            var h=InlineWindow.Find(target);var box=InlineWindow.Bounds(h,target);
            var measured=visible?Anchor.Measure(target,size,scale):new Anchor();
            bool child=InlineWindow.IsChild(h,target);
            bool owned=InlineWindow.IsOwned(h,target);
            int? score=InlineWindow.Score(h);
            bool attached=visible&&(child||owned)&&InlineWindow.Shown(h)&&!box.IsEmpty&&new Rectangle(Point.Empty,size).Contains(box);
            Reading reading;
            using(var meter=new Meter()){
                int attempts=0;
                do{reading=meter.Call(new {action="status"}).GetAwaiter().GetResult();}
                while(reading.source=="loading"&&++attempts<8);
            }
            if(!String.IsNullOrEmpty(file)){
                var dock=Dock.Layout(new Size(1600,600),2,Position.Load(),new Anchor());
                using(var image=PaintBar.Render(dock,reading,false))image.Save(file,ImageFormat.Png);
            }
            Console.WriteLine(new JavaScriptSerializer().Serialize(new{hasWindow=target!=IntPtr.Zero,foreground=target==Host.GetForegroundWindow(),
                visible,clientWidth=size.Width,clientHeight=size.Height,scale,child,owned,attached,
                renderer=owned?(InlineWindow.LayeredWindow(h)?"owned-alpha":"owned-gdi"):child?"child-gdi":"hidden",verifiedFrames=InlineWindow.VerifiedFrames(h),lastPixelMatch=score,lastPaintVerified=score.HasValue?(bool?)(score>=65):null,
                aligned=InlineWindow.Matched(h),
                scan=Anchor.LastScan,composerWidth=measured.Width,composerLeft=measured.Left,gap=measured.Gap,
                x=box.X,y=box.Y,width=box.Width,height=box.Height,login=LegacyLogin,onCodexStart=StartWithCodex,reading}));
            return reading.source=="unavailable"?2:0;
        }
        [STAThread] static int Main(string[] args){
            try {
                Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);
                string name=@"Local\Hutaodog.CodexContextBar."+WindowsIdentity.GetCurrent().User.Value;
                string arg=args.Length==0?"":args[0];
                if(arg!=""&&arg!="--on-codex"&&arg!="--exit"){
                    Console.SetOut(new StreamWriter(Console.OpenStandardOutput(),new System.Text.UTF8Encoding(false)){AutoFlush=true});
                    Console.SetError(Console.Out);
                }
                if(arg=="--on-codex"&&!Startup.Enabled)return 0;
                if(arg=="--remove-startup"){Startup.Configure(false);return 0;}
                if(arg=="--set-startup"){
                    if(args.Length!=2)throw new ArgumentException("需要 true 或 false。","args");
                    Startup.Configure(Boolean.Parse(args[1]));Console.WriteLine(Startup.Enabled.ToString().ToLowerInvariant());return 0;
                }
                if(arg=="--startup-status"){Console.WriteLine(Startup.Enabled.ToString().ToLowerInvariant());return 0;}
                if(arg=="--has-window"){Console.WriteLine(Host.Target()!=IntPtr.Zero?"true":"false");return 0;}
                if(arg=="--launch"){Startup.Run();return 0;}
                if(arg=="--probe")return Probe(args.Length>1?args[1]:null);
                if(arg=="--test")return Test();
                if(arg=="--test-owner")return TestOwner();
                if(arg=="--sample")return Sample(args);
                if(arg=="--test-ui")return UiTest(args.Length>1?args[1]:null);
                if(arg=="--exit"){
                    EventWaitHandle quit;
                    if(EventWaitHandle.TryOpenExisting(name+".stop",out quit))using(quit)quit.Set();
                    return 0;
                }
                if(arg!=""&&arg!="--on-codex")return 2;
                bool hasWindow=Host.Target()!=IntPtr.Zero;
                if(!hasWindow&&arg=="")return 0;
                // A new launch may arrive while the previous window is being torn down.
                using(var single=new Mutex(false,name)){
                    try{if(!single.WaitOne(arg==""?0:hasWindow?400:3500))return 0;}catch(AbandonedMutexException){}
                    try{
                        using(Stop=new EventWaitHandle(false,EventResetMode.AutoReset,name+".stop"))
                        using(var bar=new Strip())Application.Run(bar);
                    }finally{single.ReleaseMutex();}
                }
                return 0;
            }catch(Exception ex){Console.Error.WriteLine(ex.GetType().Name+" "+ex.Message);return 1;}
        }
    }
}
