'use strict';
const path=require('path');
const fs=require('fs');
const env=require('./studio-environments');
const deps=require('./plugin-dependencies');

function createEnvironmentService({host,manager,confirm,pick}) {
    let active;
    async function execute(op,{id,text},progress,signal) {
        const root=env.rootFor(host.python.userData);
        const rust=path.join(root,'rust');
        const managed=env.read(rust)?.managed;
        if (op==='draft-env-status') {
            try {return {...await env.probe(env.rustTools(root),signal),managed};}
            catch(e) {return {issue:e.message,managed};}
        }
        if (op==='draft-env-install') {
            const parent=await pick('选择 Rust 安装位置，将创建独立子目录',['openDirectory','createDirectory'],undefined,
                process.platform==='win32'&&fs.existsSync('D:\\')?'D:\\':host.python.userData);
            if (!parent||!await confirm('安装并启用 Rust 稳定版？','从 static.rust-lang.org 下载安装器，校验后安装到 '+parent+' 的独立目录。不会更改系统 PATH。Windows 需要本机已有 C++ 生成工具及 SDK。','安装')) return {canceled:true};
            return env.installRust(root,parent,signal,progress);
        }
        if (op==='draft-env-system') return env.selectRust(root,{mode:'system'},signal);
        if (op==='draft-env-managed'&&managed) return env.selectRust(root,{mode:'managed',bin:managed},signal);
        if (op==='draft-env-select') {
            const file=await pick('选择可信的 rustc 编译器',['openFile']);
            if (!file) return {canceled:true};
            if (path.basename(file)!==(process.platform==='win32'?'rustc.exe':'rustc')) throw Error('请选择 rustc。');
            if (!await confirm('使用此工具链？',file+'\n将运行该编译器及同目录中的 cargo。','验证并使用')) return {canceled:true};
            return env.selectRust(root,{mode:'custom',bin:path.dirname(file)},signal);
        }
        const p=(await host.list(false)).find(p=>p.id===id);
        const kind=p?.engine==='python'?'python':p?.studioKind==='rust'?'rust':null;
        if (!kind) throw Error('请重新选择 Python 或 Rust 程序。');
        const py=kind==='python',state=deps.current(root,id);
        const idle=async()=>{
            if (py?host.python.running.has(id)||host.python.pending.has(id):manager().pluginWindows.has(p.name)||manager().pluginProcesses.has(p.name))
                throw Error('请先关闭该程序。');
            if (!(await host.list(false)).some(v=>v.id===id&&v.path===p.path)) throw Error('程序列表已变化。');
        };
        if (op==='draft-env-list') {
            let spec=state?.list.join('\n')??'';
            if (py&&!state&&p.requirementsPath) {
                const stat=fs.lstatSync(p.requirementsPath);
                if (stat.isFile()&&stat.size<=4000) spec=fs.readFileSync(p.requirementsPath,'utf8');
            }
            let base;
            try {base=py?(await host.environment.resolve()).executable:env.rustTools(root).rustc;}
            catch(e) {base=e.message;}
            return {kind,name:p.name,spec,base,dir:state?.dir};
        }
        await idle();
        if (op==='draft-env-reset'&&state) {
            if (!await confirm('停用“'+p.name+'”的独立环境？',py?'下次运行使用设置中选择的共享 Python。原环境文件保留。':'下次使用 rustc 直接编译，仅支持标准库。原缓存保留。','停用')) return {canceled:true};
            await idle();
            fs.unlinkSync(path.join(env.store(root,id),'active.json'));
            return {done:true};
        }
        if (op!=='draft-env-apply') throw Error('无效的环境操作。');
        const list=deps.packages(kind,text);
        const base=py?await host.environment.resolve():null;
        const changes=['原有依赖',...(state?.list||[]),'新环境依赖',...(list.length?list:['无第三方依赖'])].join('\n');
        const tool=py?base.executable:env.rustTools(root).cargo;
        if (!await confirm('为“'+p.name+'”创建独立环境？',tool+'\n'+changes+'\n'+(py?'仅安装 PyPI wheel 包，同时更新已识别的旧版标准启动器。':'来自 crates.io 的依赖可能执行构建脚本。')+'请确认信任所列依赖及其间接依赖。成功后切换，旧环境文件保留。','创建并启用')) return {canceled:true};
        signal.throwIfAborted();
        await deps.setup({root,id,kind,list,base,signal,progress,idle:async()=>{
            await idle();
            if (py) {
                const latest=await host.environment.resolve();
                if (latest.executable!==base.executable||latest.version!==base.version) throw Error('基础解释器已变化，请重试。');
                if (!p.standalone&&fs.existsSync(path.join(p.folderPath,'standalone_launcher.py')))
                    await host.python.upgradeStandardHelpers(p.folderPath);
            }
        }});
        return {done:true};
    }
    return {
        async handle(op,r,progress=()=>{}) {
            if (op==='draft-env-cancel') {active?.abort();return {};}
            if (active) throw Error('已有环境操作正在执行。');
            active=new AbortController();
            try {return await execute(op,r,progress,active.signal);}
            finally {active=null;}
        },
        stop:()=>active?.abort()
    };
}
module.exports={createEnvironmentService};
