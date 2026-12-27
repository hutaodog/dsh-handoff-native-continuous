using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;

[assembly:System.Reflection.AssemblyFileVersion("1.1.0.0")]
namespace HandoffNative {
    // Resolve the original Store binaries, never a PATH entry or another wrapper.
    static class Launcher {
        static readonly string Root=AppDomain.CurrentDomain.BaseDirectory;
        static readonly string Apps=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"WindowsApps");
        static bool Same(string a,string b){return String.Equals(a,b,StringComparison.OrdinalIgnoreCase);}
        static string Resources(string path){
            if(String.IsNullOrEmpty(path)||!Path.IsPathRooted(path))return null;
            var dir=new DirectoryInfo(path);
            if(!Same(dir.Name,"resources")||dir.Parent==null||!Same(dir.Parent.Name,"app"))return null;
            var pkg=dir.Parent.Parent;
            if(pkg==null||pkg.Parent==null||!Same(pkg.Parent.FullName,Apps)||
               !Regex.IsMatch(pkg.Name,@"^OpenAI\.Codex_\d+(\.\d+){3}_(x64|arm64)__2p2nqsd0c76g0$",RegexOptions.IgnoreCase))return null;
            return File.Exists(Path.Combine(dir.FullName,"codex.exe"))?dir.FullName:null;
        }
        static string Find(){
            string node=Environment.GetEnvironmentVariable("CODEX_MCP_NODE_PATH");
            if(!String.IsNullOrEmpty(node)&&Path.IsPathRooted(node)&&File.Exists(node)){
                string found=Resources(Path.GetFullPath(Path.Combine(Path.GetDirectoryName(node),@"..\..")));
                if(found!=null)return found;
            }
            foreach(var process in Process.GetProcessesByName("ChatGPT"))using(process){
                try{
                    var found=Resources(Path.Combine(Path.GetDirectoryName(process.MainModule.FileName),"resources"));
                    if(found!=null)return found;
                }catch(InvalidOperationException){}catch(System.ComponentModel.Win32Exception){}
            }
            return Resources(File.ReadAllText(Path.Combine(Root,"resources.txt")).Trim());
        }
        // Encode Windows CRT arguments including quotes, empty strings and trailing slashes.
        static string Quote(string value){
            var s=new StringBuilder("\"");int slashes=0;
            foreach(char c in value){
                if(c=='\\'){slashes++;continue;}
                if(c=='"')s.Append('\\',slashes+1);
                s.Append('\\',slashes).Append(c);slashes=0;
            }
            return s.Append('\\',slashes*2).Append('"').ToString();
        }
        static bool Desktop(string[] args){
            int i=0;
            while(i<args.Length&&(args[i]=="-c"||args[i]=="--config"))i+=2;
            if(i>=args.Length||args[i]!="app-server"||Array.IndexOf(args,"--analytics-default-enabled")<0)return false;
            foreach(var arg in args)if(arg=="--listen"||arg.StartsWith("--listen=")||arg=="daemon"||arg=="--help"||arg=="--version")return false;
            return true;
        }
        static int Run(string file,string arguments,string cli,bool bridge){
            // Set STARTF_USESTDHANDLES even without a console. An implicit STDIN
            // is lost on Windows when CREATE_NO_WINDOW is used on its own.
            var info=new ProcessStartInfo(file,arguments){UseShellExecute=false,CreateNoWindow=bridge,RedirectStandardError=bridge};
            var env=info.EnvironmentVariables;
            env.Remove("CODEX_CLI_PATH");env["CODEX_APP_RUNTIME_CLI_PATH"]=cli;
            if(bridge){
                env.Remove("NODE_OPTIONS");env.Remove("NODE_PATH");env.Remove("PLUGIN_DATA");
                env["HANDOFF_DESKTOP_PARENT"]=Process.GetCurrentProcess().Id.ToString();
            }
            using(var p=Process.Start(info)){
                if(bridge){
                    var output=Console.OpenStandardError();
                    var copy=p.StandardError.BaseStream.CopyToAsync(output);
                    p.WaitForExit();try{copy.Wait(800);}catch(AggregateException){}
                }else p.WaitForExit();
                return p.ExitCode;
            }
        }
        static int Main(string[] args){
            try{
                string res=Find();if(res==null)throw new FileNotFoundException();
                string cli=Path.Combine(res,"codex.exe"),node=Path.Combine(res,@"cua_node\bin\node.exe");
                string script=Path.Combine(Root,@"codex\desktop\server.mjs");
                string argv=String.Join(" ",Array.ConvertAll(args,Quote));
                if(Desktop(args)&&File.Exists(node)&&File.Exists(script)&&File.Exists(Path.Combine(Root,"enabled"))){
                    string prefix="--disable-warning=ExperimentalWarning "+Quote(script)+" "+Quote(cli)+" ";
                    try{return Run(node,prefix+argv,cli,true);}catch(System.ComponentModel.Win32Exception){}
                }
                return Run(cli,argv,cli,false);
            }catch(Exception ex){Console.Error.WriteLine("Handoff Native: unable to start Codex ("+ex.GetType().Name+").");return 1;}
        }
    }
}
