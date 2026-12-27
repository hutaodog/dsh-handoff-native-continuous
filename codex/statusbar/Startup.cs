using System;
using System.Diagnostics;
using System.IO;
using System.Security.Principal;
using System.Windows.Forms;

[assembly:System.Reflection.AssemblyFileVersion("1.3.0.0")]

namespace HandoffNative {
    // The application ID stays the same across Store updates.
    internal static class Startup {
        const string Source="hutaodog/handoff-native:windows-bar-v1";
        const string Arguments="--on-codex";
        internal const string Channel="Microsoft-Windows-AppModel-Runtime/Admin";
        internal const string AppId="OpenAI.Codex_2p2nqsd0c76g0!App";
        internal const string Query="*[System[Provider[@Name='Microsoft-Windows-AppModel-Runtime'] and EventID=201] and EventData[Data[@Name='ApplicationName']='"+AppId+"']]";
        internal const string Subscription="<QueryList><Query Id='0'><Select Path='"+Channel+"'>"+Query+"</Select></Query></QueryList>";
        static readonly string Sid=WindowsIdentity.GetCurrent().User.Value;
        static readonly string Name="Hutaodog.CodexContextBar."+Sid;
        static string Exe {get{return Application.ExecutablePath;}}
        static dynamic Connect(){
            dynamic service=Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service",true));
            service.Connect();return service;
        }
        static dynamic Find(dynamic folder){
            dynamic task;
            try{task=folder.GetTask(Name);}
            catch(Exception ex){if(ex.HResult==unchecked((int)0x80070002))return null;throw;}
            dynamic def=task.Definition;
            if(def.RegistrationInfo.Source!=Source || def.Actions.Count!=1 || def.Actions[1].Type!=0 ||
               !String.Equals((string)def.Actions[1].Path,Exe,StringComparison.OrdinalIgnoreCase) ||
               def.Actions[1].Arguments!=Arguments || def.Principal.LogonType!=3 || def.Principal.RunLevel!=0)
                throw new IOException("已有同名的其他计划任务，已保留原任务。");
            return task;
        }
        static bool Valid(dynamic task){
            if(task==null || !task.Enabled)return false;
            dynamic def=task.Definition;
            return def.Triggers.Count==1 && def.Triggers[1].Type==0 && def.Triggers[1].Enabled &&
                def.Triggers[1].Subscription==Subscription && def.Settings.ExecutionTimeLimit=="PT0S" &&
                !def.Settings.DisallowStartIfOnBatteries && !def.Settings.StopIfGoingOnBatteries && def.Settings.MultipleInstances==0;
        }
        internal static bool Enabled {
            get{try{return Valid(Find(Connect().GetFolder(@"\")));}catch{return false;}}
        }
        internal static void Configure(bool enable){
            if(!String.Equals(Exe,Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                @"Hutaodog\CodexContextBar\CodexContextBar.exe"),StringComparison.OrdinalIgnoreCase) ||
                File.ReadAllText(Path.Combine(Program.Root,".owner"))!=Source)throw new IOException("请用安装版设置自动启动。");
            dynamic service=Connect();dynamic folder=service.GetFolder(@"\");dynamic old=Find(folder);
            if(!enable){if(old!=null)folder.DeleteTask(Name,0);return;}
            if(Valid(old))return;
            dynamic def=service.NewTask(0);
            def.RegistrationInfo.Source=Source;
            def.RegistrationInfo.Description="压缩状态条随 Codex 桌面版启动，最后一个窗口关闭后退出。在状态条设置中可关闭自动启动。";
            def.Principal.UserId=Sid;def.Principal.LogonType=3;def.Principal.RunLevel=0; // interactive, least privilege
            def.Settings.DisallowStartIfOnBatteries=false;def.Settings.StopIfGoingOnBatteries=false;
            // Deliver rapid relaunches even while the previous bar is exiting. The session mutex
            // serializes ownership of the UI and data reader.
            def.Settings.ExecutionTimeLimit="PT0S";def.Settings.MultipleInstances=0;
            dynamic trigger=def.Triggers.Create(0);trigger.Subscription=Subscription;trigger.Enabled=true;
            dynamic action=def.Actions.Create(0);action.Path=Exe;action.Arguments=Arguments;
            action.WorkingDirectory=Path.GetDirectoryName(Exe);
            folder.RegisterTaskDefinition(Name,def,old==null?2:4,Sid,null,3);
            if(!Valid(Find(folder)))throw new IOException("无法验证 Codex 启动任务。");
        }
        internal static void Run(){
            dynamic task=Find(Connect().GetFolder(@"\"));
            if(!Valid(task))throw new IOException("Codex 启动任务未启用。");
            // Launch in the user's interactive session, independent of the installer process tree.
            using(var self=Process.GetCurrentProcess())task.RunEx(null,4,self.SessionId,null);
        }
    }
}
