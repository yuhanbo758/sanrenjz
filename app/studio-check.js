'use strict';
const fs=require('fs');
const path=require('path');
const {execFile}=require('child_process');
const {Script}=require('vm');

function command(file,args,{cwd,env,signal},input) {
    return new Promise((resolve,reject)=>{
        const child=execFile(file,args,{cwd,env,signal,windowsHide:true,shell:false,timeout:45000,maxBuffer:1024*1024},
            (error,stdout,stderr)=>{
                if (signal?.aborted) return reject(Error('已停止。'));
                if (error && (typeof error.code!=='number'||error.killed)) return reject(Error('检查进程不可用或已超时。'));
                resolve({failed:!!error,stdout,stderr});
            });
        child.stdin?.on('error',()=>{});
        child.stdin?.end(input);
    });
}

// 只执行解析器或编译器，绝不为了自动检查而运行生成的本机程序。
async function checkSource(kind,source,{assets,host,signal,id}) {
    if (kind==='tools'||kind==='page') {
        const scripts=[...source.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)];
        if (scripts.length!==(source.match(/<script\b/gi)||[]).length) return {error:'script 标签未闭合'};
        let index=0;
        for (const [,attrs,js] of scripts) {
            if (kind==='page' && /\bsrc\s*=/.test(attrs)) continue;
            if (/\bsrc\s*=/.test(attrs)) return {error:'不允许外部脚本'};
            if (/application\/json/.test(attrs)) continue;
            try { new Script(js,{filename:'inline.js'}); }
            catch(e){ return {error:'第 '+(index+1)+' 段脚本第 '+(e.stack.match(/inline.js:(\d+)/)?.[1]||'?')+' 行 '+e.message.slice(0,120)}; }
            index++;
        }
        return {ok:true,label:'HTML 内联脚本检查通过 · '+index+' 段'};
    }
    const cwd=fs.mkdtempSync(path.join(require('os').tmpdir(),'sjz-check-'));
    try {
        if (kind==='python') {
            if (!host.environment) return {skipped:true,label:'未配置解释器，未检查 Python 语法'};
            const runtime=await ((id&&host.python?.resolveRuntime)?host.python.resolveRuntime(id):host.environment.resolve());
            const script="import sys\ntry: compile(sys.stdin.buffer.read(), 'main.py', 'exec')\nexcept SyntaxError as e: print(e.lineno, e.msg); sys.exit(1)";
            const result=await command(runtime.executable,['-I','-S','-X','utf8','-c',script],{cwd,env:runtime.env,signal},source);
            return result.failed?{error:'Python 语法错误 '+result.stdout.trim().slice(0,160)}:{ok:true,label:'Python 语法检查通过'};
        }
        if (id && process.env.SANRENJZ_ENV_ROOT) {
            try {
                if (await require('./plugin-dependencies').buildRust(process.env.SANRENJZ_ENV_ROOT,id,source,signal,true))
                    return {ok:true,label:'Cargo 离线编译和链接通过'};
            } catch(e) {
                if (signal?.aborted) throw e;
                return {error:'独立依赖编译失败。'+e.message.slice(0,180)};
            }
        }
        const compiler=require(path.join(assets,'rust','preload.js')).compiler();
        const result=await command(compiler,['--edition=2021','--error-format=json','--crate-name','studio_check','-','-o',path.join(cwd,'check'+(process.platform==='win32'?'.exe':''))],{cwd,signal},source);
        if (!result.failed) return {ok:true,label:'Rust 编译和链接通过'};
        for (const line of result.stderr.split('\n')) {
            let d;
            try {d=JSON.parse(line);} catch {continue;}
            if (d.level!=='error') continue;
            if (!d.spans?.length || /linker|linking with/i.test(d.message)) return {skipped:true,label:'Rust 编译环境或链接异常，请检查工具链。',blocked:true};
            return {error:'Rust 第 '+d.spans[0].line_start+' 行 '+d.message.slice(0,180)};
        }
        return {error:'Rust 编译未通过'};
    } catch (e) {
        if (signal?.aborted) throw Error('已停止。');
        if (e.code==='PYTHON_UNCONFIGURED') return {skipped:true,label:'未配置解释器，未检查 Python 语法'};
        return {skipped:true,label:kind==='python'?'未能检查，请在设置中检查所选 Python 解释器。':'未能编译，请检查 rustc 和链接器。',blocked:true};
    } finally {fs.rmSync(cwd,{recursive:true,force:true});}
}
module.exports={checkSource,command};
