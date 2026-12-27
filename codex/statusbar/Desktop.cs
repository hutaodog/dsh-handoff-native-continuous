using System;
using System.IO;
using System.Drawing;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Web.Script.Serialization;

namespace HandoffNative {
    internal static class Host {
        [StructLayout(LayoutKind.Sequential)] struct Rect {public int L,T,R,B;}
        [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
        [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
        [DllImport("user32.dll")] internal static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out int id);
        [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h,out Rect r);
        [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
        [DllImport("user32.dll")] static extern bool IsHungAppWindow(IntPtr h);
        [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h,uint flags);
        internal static string Runtime;
        static int pid;
        static readonly int session=Process.GetCurrentProcess().SessionId;
        static IntPtr cached;
        internal static bool Measure(IntPtr target,out Size size,out float scale){
            size=Size.Empty;scale=1f;
            Rect r;
            if(target==IntPtr.Zero||!IsWindowVisible(target)||IsIconic(target)||IsHungAppWindow(target)||
               GetAncestor(target,2)!=target||!GetClientRect(target,out r))return false;
            scale=Math.Max(1f,GetDpiForWindow(target)/96f);
            size=new Size(r.R-r.L,r.B-r.T);
            return size.Width>=232*scale&&size.Height>=120*scale;
        }
        internal static IntPtr Target(){
            int id;
            if(cached!=IntPtr.Zero&&GetWindowThreadProcessId(cached,out id)!=0&&id==pid&&IsWindowVisible(cached))return cached;
            cached=MainWindow();
            if(cached!=IntPtr.Zero)GetWindowThreadProcessId(cached,out pid);
            return cached;
        }
        static bool IsHost(Process p) {
            if(!String.Equals(p.ProcessName,"ChatGPT",StringComparison.OrdinalIgnoreCase)&&!String.Equals(p.ProcessName,"Codex",StringComparison.OrdinalIgnoreCase))return false;
            var dir=new FileInfo(p.MainModule.FileName).Directory;
            return dir!=null && dir.Parent!=null && dir.Parent.Name.StartsWith("OpenAI.Codex_",StringComparison.OrdinalIgnoreCase);
        }
        static bool FindHost(bool needWindow,out IntPtr window){
            window=IntPtr.Zero;
            foreach(string program in new[]{"ChatGPT","Codex"}){
                var candidates=Process.GetProcessesByName(program);
                try{
                    foreach(Process p in candidates)try{
                        if(p.SessionId!=session||(needWindow&&p.MainWindowHandle==IntPtr.Zero)||!IsHost(p))continue;
                        if(needWindow){
                            Runtime=Path.Combine(Path.GetDirectoryName(p.MainModule.FileName),"resources","cua_node","bin","node.exe");
                            window=p.MainWindowHandle;
                        }
                        return true;
                    }catch(InvalidOperationException){}catch(System.ComponentModel.Win32Exception){}
                }finally{foreach(var p in candidates)p.Dispose();}
            }
            return false;
        }
        internal static bool Launching(){IntPtr ignored;return FindHost(false,out ignored);}
        internal static IntPtr MainWindow(){IntPtr h;FindHost(true,out h);return h;}
    }
    internal sealed class Meter:IDisposable {
        Process proc;
        JavaScriptSerializer json=new JavaScriptSerializer();
        internal bool Busy;
        internal void Open() {
            if(proc!=null && !proc.HasExited) return;
            Dispose();
            string exe=Host.Runtime;
            if(!File.Exists(exe))exe=File.ReadAllText(Path.Combine(Program.Root,"runtime.txt")).Trim();
            if(!Path.IsPathRooted(exe)||!File.Exists(exe))throw new FileNotFoundException();
            var info=new ProcessStartInfo(exe,"--disable-warning=ExperimentalWarning codex/statusbar/worker.mjs"){
                WorkingDirectory=Program.Root,UseShellExecute=false,CreateNoWindow=true,
                RedirectStandardInput=true,RedirectStandardOutput=true
            };
            foreach(var key in new[]{"PLUGIN_DATA","CODEX_SESSION_ID","CODEX_THREAD_ID","NODE_OPTIONS","NODE_PATH"}) info.EnvironmentVariables.Remove(key);
            info.EnvironmentVariables["CODEX_HOME"]=File.ReadAllText(Path.Combine(Program.Root,"home.txt")).Trim();
            proc=Process.Start(info);
        }
        internal async Task<Reading> Call(object request) {
            if(Busy)throw new InvalidOperationException();
            Busy=true;
            try {
                Open();
                proc.StandardInput.WriteLine(json.Serialize(request));proc.StandardInput.Flush();
                var read=proc.StandardOutput.ReadLineAsync();
                if(await Task.WhenAny(read,Task.Delay(6500))!=read)throw new TimeoutException();
                var line=await read;
                if(String.IsNullOrEmpty(line))throw new IOException();
                return json.Deserialize<Reading>(line);
            } catch {Dispose();return new Reading{source="unavailable"};}
            finally {Busy=false;}
        }
        public void Dispose(){
            if(proc==null)return;
            try {proc.StandardInput.Close();if(!proc.WaitForExit(500))proc.Kill();} catch {}
            proc.Dispose();proc=null;
        }
    }
    internal sealed class Options:Form {
        NumericUpDown turns,steps,pct,reserve;
        CheckBox on,auto,manual,mini,light,continuation;
        Button apply;
        Meter meter;
        Position pos;
        bool canEdit,reset;
        Label help;
        Label Caption(string text,int x,int y,int w,int h){
            var l=new Label{Text=text,Location=new Point(x,y),Size=new Size(w,h),ForeColor=Color.FromArgb(56,68,86)};
            Controls.Add(l);return l;
        }
        NumericUpDown Number(string title,int x,decimal n,int max,int digits){
            Caption(title,x,145,116,23);
            var field=new NumericUpDown{Location=new Point(x,168),Width=105,Maximum=max,Minimum=digits==0?1:.01M,
                DecimalPlaces=digits,Value=Math.Max(digits==0?1:.01M,Math.Min(max,n)),Enabled=canEdit};
            Controls.Add(field);return field;
        }
        CheckBox Check(string title,int x,int y,bool check){
            var c=new CheckBox{Text=title,Location=new Point(x,y),AutoSize=true,Checked=check};Controls.Add(c);return c;
        }
        Button Action(string label,int x,int y,int width){
            var b=new Button{Text=label,Location=new Point(x,y),Size=new Size(width,32),FlatStyle=FlatStyle.Flat,BackColor=Color.White,Cursor=Cursors.Hand};
            b.FlatAppearance.BorderColor=Color.FromArgb(192,200,213);Controls.Add(b);return b;
        }
        internal Options(Reading state,Position pref,Meter worker){
            pos=pref;meter=worker; canEdit=state.turnLimit>0&&state.stepLimit>0&&state.percentLimit>0&&state.stepLimit<=1000000&&state.turnLimit<=1000000;
            Text="Codex 压缩状态条";Font=new Font("Microsoft YaHei UI",9f);BackColor=Color.White;
            FormBorderStyle=FormBorderStyle.FixedDialog;MaximizeBox=MinimizeBox=false;StartPosition=FormStartPosition.CenterScreen;
            AutoScaleMode=AutoScaleMode.None;
            ClientSize=new Size(430,508);ShowInTaskbar=false;
            Caption("会话用量",22,16,380,27).Font=new Font(Font.FontFamily,11f,FontStyle.Bold);
            Caption(state.Details,22,45,392,63);
            on=Check("启用阈值提醒和自动压缩",22,113,state.enabled);on.Enabled=canEdit;
            continuation=Check("步骤压缩后自动续接",229,113,state.stepContinuation);
            continuation.Enabled=canEdit&&on.Checked;
            on.CheckedChanged+=delegate {continuation.Enabled=canEdit&&on.Checked;};
            turns=Number("轮数",22,state.turnLimit,1000000,0);steps=Number("步数",157,state.stepLimit,1000000,0);
            pct=Number("上下文占用 (%)",292,(decimal)state.percentLimit,100,2);
            Caption("中转保护线",22,209,90,23);
            reserve=new NumericUpDown{Location=new Point(108,206),Width=78,Minimum=0,Maximum=1000000,Value=state.relayGuardAt,Enabled=canEdit};Controls.Add(reserve);
            Caption("次本地请求，填 0 关闭提前保护",195,209,218,23);
            help=Caption(canEdit?"保护线含失败和重试。开启续接后，桌面主会话在工具结束且达到步数或保护线时压缩，随后自动继续。":"未读取到插件配置，暂时只能调整外观。",22,244,389,49);
            Caption("显示和启动",22,298,350,27).Font=new Font(Font.FontFamily,11f,FontStyle.Bold);
            manual=Check("保留横向微调",22,336,pos.Manual);mini=Check("精简模式",231,336,pos.Mini);
            bool startWithApp=Program.StartWithCodex;
            light=Check("强制浅色外观",22,368,pos.Light);auto=Check("随 Codex 启动",231,368,startWithApp);
            Caption("实 = 服务事件，估 = 本地估算，钩 = 插件钩子。",22,410,391,25);
            var center=Action("恢复位置",22,449,100);center.Click+=delegate{reset=true;manual.Checked=false;center.Text="保存后恢复";};
            var cancel=Action("取消",226,449,83);cancel.DialogResult=DialogResult.Cancel;CancelButton=cancel;
            apply=Action("保存",320,449,86);apply.BackColor=Color.FromArgb(19,107,92);apply.ForeColor=Color.White;
            apply.FlatAppearance.BorderSize=0;AcceptButton=apply;
            using(var screen=CreateGraphics()){
                float zoom=screen.DpiX/96f;
                if(zoom>1f)Scale(new SizeF(zoom,zoom));
            }
            apply.Click+=async delegate {
                apply.Enabled=false;
                try {
                    if(canEdit&&(state.enabled!=on.Checked || state.stepContinuation!=continuation.Checked || state.turnLimit!=turns.Value || state.stepLimit!=steps.Value || state.relayGuardAt!=reserve.Value || Math.Round((decimal)state.percentLimit,2)!=pct.Value)){
                        while(meter.Busy)await Task.Delay(80);
                        Reading result=await meter.Call(new {action="set",enabled=on.Checked,stepContinuation=continuation.Checked,turnLimit=(int)turns.Value,stepLimit=(int)steps.Value,percentLimit=pct.Value,relayGuardAt=(int)reserve.Value});
                        if(result.source!="saved")throw new IOException();
                    }
                    if(auto.Checked!=startWithApp){Startup.Configure(auto.Checked);startWithApp=auto.Checked;}
                    pos.Manual=manual.Checked;pos.Mini=mini.Checked;pos.Light=light.Checked;
                    if(reset||!pos.Manual)pos.Shift=0;
                    pos.Save();DialogResult=DialogResult.OK;
                } catch {help.ForeColor=Color.Firebrick;help.Text="未能保存全部设置，请检查本地插件及文件权限后重试。";}
                finally {apply.Enabled=true;}
            };
        }
    }
}
