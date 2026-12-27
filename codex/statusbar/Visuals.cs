using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.Globalization;
using System.IO;
using System.Web.Script.Serialization;

namespace HandoffNative {
    public class Reading {
        public string source {get;set;}
        public int? turn {get;set;}
        public int? step {get;set;}
        public int? count {get;set;}
        public int turnLimit {get;set;}
        public int stepLimit {get;set;}
        public double percentLimit {get;set;}
        public double? percent {get;set;}
        public long? tokens {get;set;}
        public long? window {get;set;}
        public bool enabled {get;set;}
        public int level {get;set;}
        public int relayGuardAt {get;set;}
        public int retries {get;set;}
        public bool stepContinuation {get;set;}
        public bool stepReady {get;set;}
        public string phase {get;set;}
        public bool Ready {get {return source=="hooks"||source=="estimate"||source=="desktop";}}
        public string Mode {get {
            if(!enabled||phase=="off")return "关闭";
            if(phase=="syncing")return "同步中";
            if(phase=="resuming")return "续接中";
            if(phase=="unconfirmed")return "待核对";
            if(phase=="requested")return "压缩中";
            if(phase=="failed")return "待核对";
            if(phase=="waiting")return "待空闲";
            if(phase=="native")return "仅原生";
            return phase=="ready"?(stepContinuation&&stepReady?"续接":"自动"):"仅提醒";
        }}
        public string Tag {get {
            if(source=="idle") return "请打开本地会话";
            if(source=="loading") return "正在读取";
            if(source=="pending") return "待计数";
            if(!Ready) return "数据暂不可用";
            return (source=="estimate"?"估":source=="hooks"?"钩":"实")+"·"+Mode;
        }}
        public string Usage {get {return percent.HasValue ? percent.Value.ToString("0.#",CultureInfo.InvariantCulture)+"%" : "—";}}
        public string Details {get {
            string desc = source=="hooks" ? "钩子计数" : source=="estimate" ? "用量估算" : source=="desktop"?"服务事件计数":Tag;
            if(Ready && tokens.HasValue && window.HasValue)
                desc=String.Format("上下文约 {0}    {1:N0} / {2:N0} tokens\n",Usage,tokens,window)+desc;
            if(Ready) desc+="  ·  "+Mode+"  ·  额外失败或重试 "+retries+" 次\n"+
                (!enabled?"插件调度已关闭":phase=="native"?"此线程仅支持 Codex 原生上下文压缩":
                 phase=="unconfirmed"?"未确认自动续接，请核对当前任务是否仍在运行":
                 phase=="syncing"?"正在读取本次会话的历史计数":phase=="resuming"?"已压缩，正在核对会话并续接":
                 phase=="failed"?"压缩未确认，请检查会话并按需执行 /compact":phase=="requested"?"已请求压缩，等待完成记录":
                 phase=="waiting"?"保护已触发，等待下一个安全时机":
                 phase=="ready"?(stepContinuation&&stepReady?"已开启工具步骤结束后压缩并续接":"空闲自动压缩已接入"):"自动压缩未接入，可在会话里输入 /compact");
            return desc;
        }}
    }
    public class Position {
        // Deliberately ignore X, Y and Inside from the previous floating window.
        public bool Mini {get;set;}
        public bool Light {get;set;}
        public bool PreferOwned {get;set;}
        public bool Manual {get;set;}
        public int Shift {get;set;}
        internal static Position Load() {
            try {return new JavaScriptSerializer().Deserialize<Position>(File.ReadAllText(Program.Config))??new Position();}
            catch {return new Position();}
        }
        internal void Save() {
            var tmp=Program.Config+".new";
            File.WriteAllText(tmp,new JavaScriptSerializer().Serialize(this));
            if(File.Exists(Program.Config)) File.Replace(tmp,Program.Config,null); else File.Move(tmp,Program.Config);
        }
    }
    internal struct Dock {
        internal Rectangle Box;
        internal bool Light,Mini,Matched;
        internal float Scale;
        internal int Center;
        internal Color Background;
        internal static int Px(float value,float scale){return (int)Math.Round(value*scale,MidpointRounding.AwayFromZero);}
        internal static Dock Layout(Size client,float scale,Position pref,Anchor anchor) {
            if(scale<.75f||scale>6||client.Width<Px(232,scale)||client.Height<Px(120,scale))return new Dock();
            bool matched=anchor.Width>0 && anchor.Left>=0 && anchor.Left+anchor.Width<=client.Width;
            int left=matched?anchor.Left:0,right=matched?anchor.Left+anchor.Width:client.Width;
            int pad=Px(32,scale),free=right-left-2*pad;
            if(free<Px(160,scale))return new Dock();
            bool mini=pref.Mini||free<Px(326,scale);
            int width=Math.Min(free,Px(mini?196:326,scale));
            int gap=matched?anchor.Gap:Px(15,scale);
            int inset=Px(2,scale),height=Math.Min(Px(13,scale),gap-inset);
            if(height<Px(10,scale)||gap>Px(28,scale))return new Dock();
            int middle=(left+right)/2,center=middle;
            if(pref.Manual)center=middle+Px(Math.Max(-12000,Math.Min(12000,pref.Shift)),scale);
            int x=Math.Min(right-pad-width,Math.Max(left+pad,center-width/2));
            return new Dock{Box=new Rectangle(x,client.Height-gap+(gap-height-inset)/2,width,height),
                Background=matched?Color.FromArgb(255,Color.FromArgb(anchor.Background)):(pref.Light?Color.White:Color.FromArgb(24,24,24)),
                Scale=scale,Center=middle,Mini=mini,Light=pref.Light||(matched&&anchor.Light),Matched=matched};
        }
    }

    internal static class PaintBar {
        static Color Hex(string c){return ColorTranslator.FromHtml(c);}
        static string Short(int? number){
            if(!number.HasValue)return "—";
            int n=number.Value;
            return n>=1000000?(n/1000000d).ToString("0.#",CultureInfo.InvariantCulture)+"M":
                n>=10000?(n/1000d).ToString("0.#",CultureInfo.InvariantCulture)+"k":n.ToString(CultureInfo.InvariantCulture);
        }
        static void Label(Graphics g,string text,Color color,float x,float width,float size,float height){
            using(var font=new Font("Microsoft YaHei UI",size,GraphicsUnit.Pixel))
            using(var brush=new SolidBrush(color))
            using(var fmt=new StringFormat(StringFormat.GenericTypographic){Alignment=StringAlignment.Center,LineAlignment=StringAlignment.Center,FormatFlags=StringFormatFlags.NoWrap|StringFormatFlags.NoClip}){
                float measured=g.MeasureString(text,font,Int32.MaxValue,fmt).Width;
                var saved=g.Save();
                g.TranslateTransform(x+width/2,0);
                if(measured>width)g.ScaleTransform(width/measured,1);
                g.DrawString(text,font,brush,new PointF(0,height/2),fmt);
                g.Restore(saved);
            }
        }
        internal static Bitmap Render(Dock dock,Reading m,bool hot) {
            var size=dock.Box.Size;
            var bmp=new Bitmap(size.Width,size.Height,System.Drawing.Imaging.PixelFormat.Format32bppPArgb);
            using(var g=Graphics.FromImage(bmp)){
                // Keep spaces clickable without drawing an opaque background.
                g.Clear(Color.FromArgb(1,0,0,0));
                g.SmoothingMode=SmoothingMode.AntiAlias;g.TextRenderingHint=TextRenderingHint.AntiAliasGridFit;
                float s=dock.Scale,h=size.Height,mid=h/2;
                bool light=dock.Light,mini=dock.Mini;
                float unit=size.Width/(mini?196f:326f);
                float font=Math.Min(11f*s,h*.87f);
                var ink=Hex(light?(hot?"#172126":"#3B4248"):(hot?"#FFFFFF":"#D2D3D5"));
                var muted=Hex(light?"#626A70":"#A4A6AB");
                var edge=Hex(light?"#BCC2C4":"#505258");
                var normal=Hex(light?"#007565":"#64D8B5");
                var warm=Hex(light?"#9A5600":"#FFC36A");
                var alert=Hex(light?"#B32732":"#FF837A");
                Func<double?,double,Color,Color> metric=(n,limit,basic)=>!m.enabled||!n.HasValue||limit<=0?muted:n>=limit?alert:n>=limit*.8?warm:basic;
                var usage=metric(m.percent,m.percentLimit,normal);
                Action<string,Color,float,float> text=(value,c,x,w)=>Label(g,value,c,x*unit,w*unit,font,h);
                Action<int> split=x=>{using(var pen=new Pen(edge,Math.Max(1f,s*.8f)))g.DrawLine(pen,x*unit,mid-3.5f*s,x*unit,mid+3.5f*s);};
                if(!m.Ready){
                    text("上下文  ·  "+m.Tag,muted,0,mini?196:326);
                }else if(hot&&m.tokens.HasValue&&m.window.HasValue){
                    string counts=String.Format("{0:N0} / {1:N0} tokens",m.tokens,m.window);
                    if(mini)text(m.Usage+"   "+counts,ink,0,196);
                    else{
                        text(m.Usage,usage,1,41);text(counts,ink,48,145);split(201);
                        text(!m.enabled?"提醒关闭":m.level==2?"已达阈值":m.level==1?"接近阈值":"未达阈值",!m.enabled?muted:m.level==2?alert:m.level==1?warm:ink,209,55);
                        text("点按设置",muted,272,52);
                    }
                }else if(mini){
                    text((m.source=="estimate"?"约 ":"")+m.Usage,usage,0,46);
                    split(49);text(Short(m.turn)+"轮",metric(m.turn,m.turnLimit,ink),51,30);
                    text(Short(m.step)+"步",metric(m.step,m.stepLimit,ink),82,31);
                    split(114);text("压"+Short(m.count),ink,116,26);text(m.Tag,m.phase=="ready"?normal:warm,144,51);
                }else{
                    text("上下文",muted,0,36);text(m.Usage,usage,38,36);
                    float start=78*unit,len=19*unit;
                    using(var p=new Pen(edge,3*s){StartCap=LineCap.Round,EndCap=LineCap.Round}){
                        g.DrawLine(p,start,mid,start+len,mid);
                        if(m.percent>0){p.Color=usage;g.DrawLine(p,start,mid,start+len*(float)Math.Min(1,m.percent.Value/100),mid);}
                    }
                    split(105);
                    text("轮",muted,109,13);text(Short(m.turn)+"/"+Short(m.turnLimit),metric(m.turn,m.turnLimit,ink),123,35);
                    split(162);
                    text("步",muted,166,13);text(Short(m.step)+"/"+Short(m.stepLimit),m.level==2?alert:metric(m.step,m.stepLimit,ink),180,35);
                    split(219);
                    text("压缩 "+Short(m.count)+" 次",ink,222,44);text(m.Tag,!m.enabled?muted:m.phase=="ready"?normal:m.phase=="failed"?alert:warm,269,56);
                }
            }
            return bmp;
        }
    }
}
