(() => {
    const limit=16*1024*1024;
    const supported=file=>/\.(png|jpe?g|webp|bmp)$/i.test(file);
    const wantsRow=goal=>/(删除|删掉|去掉|移除|去除|抹掉|删去|删).{0,160}(这行|整行|一行|第.{1,5}行|那行|所在行|该行)|(?:这行|整行|这一行|所在行).{0,30}(删除|去掉|移除)/.test(goal);
    function canvas(w,h) {
        return Object.assign(document.createElement('canvas'),{width:w,height:h});
    }
    async function raster(source) {
        let blob=source;
        if (typeof source==='string') {
            const fs=require('fs').promises;
            const info=await fs.lstat(source);
            if (!info.isFile()||!supported(source)||info.size>limit) throw Error('请选择 16 MB 以内的 PNG、JPEG、WebP 或 BMP 图片。');
            blob=new Blob([await fs.readFile(source)]);
        }
        if (!blob.size||blob.size>limit) throw Error('图片为空或超过 16 MB。');
        const bitmap=await createImageBitmap(blob).catch(()=>{throw Error('无法解码图片，请尝试粘贴 PNG 截图。');});
        try {
            const {width:w,height:h}=bitmap;
            if (w*h>16000000||Math.max(w,h)>16384) throw Error('图片尺寸过大，请先裁剪。');
            const image=canvas(w,h);
            image.getContext('2d').drawImage(bitmap,0,0);
            return image;
        } finally {bitmap.close();}
    }
    async function png(image) {
        const blob=await new Promise(resolve=>image.toBlob(resolve,'image/png'));
        if (!blob||blob.size>limit) throw Error('转为 PNG 后超过 16 MB，请缩小图片。');
        return new Uint8Array(await blob.arrayBuffer());
    }
    async function encode(paths) {
        if (!paths.length) return undefined;
        const pictures=[];
        for (const path of paths) pictures.push(await png(await raster(path)));
        return pictures;
    }
    function bind({target,call,get,set,status,locked}) {
        let reading=false;
        target.addEventListener('paste',async e=>{
            const data=e.clipboardData;
            if (!data) return;
            let files=Array.from(data.files).filter(f=>f.type.startsWith('image/'));
            if (!files.length) files=Array.from(data.items).filter(i=>i.kind==='file'&&i.type.startsWith('image/')).map(i=>i.getAsFile()).filter(Boolean);
            if (!files.length) return;
            e.preventDefault();e.stopPropagation();
            if (reading||locked()) return status('请等待当前任务完成后再粘贴。');
            const old=get();
            if (old.some(p=>!supported(p))) return status('请先移除其他类型的文件，再粘贴图片。');
            if (old.length+files.length>4) return status('最多附加 4 张图片。');
            reading=true;
            try {
                const paths=old.slice();
                for (const file of files) paths.push((await call('picture-paste',{png:await png(await raster(file))})).file);
                if (get()!==old||locked()||!target.isConnected) return;
                await set(paths);
            } catch(e) {status(e.message);}
            finally {reading=false;}
        });
        return ()=>reading;
    }
    function strip(parent,paths,remove) {
        parent.replaceChildren();
        if (!paths.length||paths.length>4||!paths.every(supported)) return;
        paths.forEach((path,i)=>{
            const button=document.createElement('button');
            button.type='button';
            button.title='移除第 '+(i+1)+' 张图片';
            button.setAttribute('aria-label',button.title);
            button.onclick=()=>remove(paths.filter(p=>p!==path));
            const thumb=canvas(96,76);
            button.append(thumb,'×');parent.append(button);
            raster(path).then(image=>{
                const k=Math.min(96/image.width,76/image.height);
                const w=image.width*k,h=image.height*k;
                thumb.getContext('2d').drawImage(image,(96-w)/2,(76-h)/2,w,h);
            }).catch(()=>{button.title='无法预览，点击移除';});
        });
    }
    // 用水平明暗跳变找到文字带，行间空白各分一半。复杂背景可手动拖选覆盖。
    function bands(image) {
        const {width:w,height:h}=image;
        const pixels=image.getContext('2d').getImageData(0,0,w,h).data;
        const lines=[];
        for (let y=0;y<h;y++) {
            let edges=0;
            for (let i=(y*w+1)*4;i<(y+1)*w*4;i+=4) {
                if (Math.abs(pixels[i]-pixels[i-4])+Math.abs(pixels[i+1]-pixels[i-3])+Math.abs(pixels[i+2]-pixels[i-2])+Math.abs(pixels[i+3]-pixels[i-1])>100&&++edges>=6) break;
            }
            if (edges<6) continue;
            const last=lines.at(-1);
            if (last&&y-last.end<=2) last.end=y+1;
            else lines.push({start:y,end:y+1});
        }
        const rows=lines.filter(r=>r.end-r.start>=5);
        return rows.map(({start,end},i)=>{
            const pad=Math.ceil((end-start)*0.8);
            const top=Math.max(0,start-pad,Math.floor((start+(rows[i-1]?.end??-h))/2));
            const bottom=Math.min(h,end+pad,Math.floor((end+(rows[i+1]?.start??h*2))/2));
            return {top,bottom,center:Math.floor((start+end)/2)};
        }).filter(r=>r.bottom-r.top<h);
    }
    function numbered(image,rows) {
        const guide=canvas(image.width+52,image.height),ctx=guide.getContext('2d');
        ctx.fillStyle='#183568';ctx.fillRect(0,0,52,image.height);
        ctx.drawImage(image,52,0);
        ctx.fillStyle='white';ctx.textAlign='center';ctx.textBaseline='middle';
        rows.forEach(({top,bottom,center},i)=>{
            ctx.font='bold '+Math.min(22,bottom-top-1)+'px Arial';
            ctx.fillText(String(i+1),26,center);
        });
        return guide;
    }
    async function locate(call,route,goal,image,rows) {
        const content='读图并定位需求指向的文字行。图片最左侧蓝栏是额外标注的行号。仅返回 JSON {"row":整数}，row 是目标左边的蓝栏编号，不是文字内容或像素。无法确定唯一目标时返回 {"row":0}。需求：'+goal;
        const result=await call('chat',{route,messages:[{role:'user',content}],pictures:[await png(numbered(image,rows))]});
        if (result.canceled) return null;
        let row;
        try {row=JSON.parse(result.text.replace(/^\s*\x60{3}(json)?|\x60{3}\s*$/gi,'')).row;} catch {}
        if (!Number.isInteger(row)||!rows[row-1]) throw Error('无法确定唯一匹配行。');
        return rows[row-1];
    }
    async function editRow({file,goal,route,call,auto=false,done}) {
        if (document.getElementById('picture-row')) return;
        const image=await raster(file),w=image.width,h=image.height;
        if (document.getElementById('picture-row')) return;
        if (h<2) throw Error('图片高度不足。');
        const rows=bands(image);
        const box=document.createElement('dialog');
        box.id='picture-row';
        box.innerHTML='<header><strong>删除截图中的一行</strong><button data-id="close" aria-label="关闭">×</button></header>'+
            '<p>点击文字行或上下拖选。红色区域会整行移除，上下内容自动拼接。</p>'+
            '<div class="row-scroll"><div class="row-original"><div class="row-mark" hidden></div></div></div>'+
            '<div class="row-fields"><label>起点 <input type="number" min="0"></label><label>终点 <input type="number" min="1"></label><small>像素</small><button data-id="locate">AI 定位</button><button data-id="preview" disabled>预览结果</button></div>'+
            '<p role="status"></p><footer><button data-id="copy" disabled>复制结果</button><button data-id="save" disabled>另存为 PNG</button></footer>';
        const find=s=>box.querySelector(s),btn=id=>find('[data-id="'+id+'"]');
        const area=find('.row-original'),mark=find('.row-mark'),info=find('[role=status]');
        const [start,end]=box.querySelectorAll('input');
        start.max=h-1;end.max=h;
        area.prepend(image);
        const output=canvas(w,1);
        output.hidden=true;find('.row-scroll').append(output);
        let drag=null,waiting=false,preview=false;
        function view(active) {
            preview=active;
            area.hidden=active;output.hidden=!active;
            btn('preview').textContent=active?'返回选区':'预览结果';
            start.disabled=end.disabled=active||waiting;
            btn('locate').disabled=active||waiting||!goal||!route||!rows.length;
            btn('locate').title=goal?'将标有行号的截图和需求发给当前模型':'请在需求框中写明要删除哪一行';
        }
        function update() {
            const a=start.valueAsNumber,b=end.valueAsNumber;
            const valid=Number.isInteger(a)&&Number.isInteger(b)&&a>=0&&a<b&&b<=h&&b-a<h;
            mark.hidden=!valid;
            btn('save').disabled=btn('copy').disabled=btn('preview').disabled=!valid||waiting;
            view(false);
            if (!valid) {info.textContent='请选取要删除的范围，至少保留一行像素。';return;}
            mark.style.top=100*a/h+'%';mark.style.height=100*(b-a)/h+'%';
            info.textContent='移除 '+(b-a)+' px，结果为 '+w+' × '+(h-b+a)+' px。原图不变。';
        }
        function select(a,b) {start.value=a;end.value=b;update();}
        function result() {
            const a=start.valueAsNumber,b=end.valueAsNumber;
            output.height=h-b+a;
            const ctx=output.getContext('2d');
            if (a) ctx.drawImage(image,0,0,w,a,0,0,w,a);
            if (b<h) ctx.drawImage(image,0,b,w,h-b,0,a,w,h-b);
            return output;
        }
        start.oninput=end.oninput=update;
        const y=e=>{const rect=image.getBoundingClientRect();return Math.max(0,Math.min(h-1,Math.floor(h*(e.clientY-rect.top)/rect.height)));};
        image.onpointerdown=e=>{if (!waiting&&e.button===0) {image.setPointerCapture(e.pointerId);drag=y(e);}};
        image.onpointermove=e=>{if (drag!==null) select(Math.min(drag,y(e)),Math.max(drag,y(e))+1);};
        image.onpointercancel=()=>drag=null;
        image.onpointerup=e=>{
            if (drag===null) return;
            const pos=y(e),line=rows.find(r=>r.top<=pos&&pos<r.bottom);
            if (line&&Math.abs(pos-drag)<3) select(line.top,line.bottom);
            else select(Math.min(drag,pos),Math.max(drag,pos)+1);
            drag=null;
        };
        btn('preview').onclick=()=>{if (!preview) result();view(!preview);};
        btn('copy').onclick=async()=>{
            try {
                const {nativeImage,clipboard}=require('electron');
                clipboard.writeImage(nativeImage.createFromBuffer(Buffer.from(await png(result()))));
                info.textContent='已复制处理后的图片。';
            } catch(e) {info.textContent=e.message;}
        };
        btn('save').onclick=async()=>{
            btn('save').disabled=true;
            try {
                const out=await call('picture-save',{png:await png(result())});
                if (!out.canceled) {box.close();done(out.file);}
            } catch(e) {info.textContent=e.message;}
            finally {btn('save').disabled=false;}
        };
        btn('locate').onclick=async()=>{
            waiting=true;update();info.textContent='等待 AI 定位，可关闭窗口停止…';
            try {
                const match=await locate(call,route,goal,image,rows);
                waiting=false;update();
                if (match) {
                    select(match.top,match.bottom);
                    mark.scrollIntoView({block:'center'});
                    info.textContent='已标记建议范围，请核对红色选区和预览后另存。';
                } else info.textContent='已取消发送，可直接拖选。';
            } catch(e) {waiting=false;update();info.textContent=e.message+' 可直接在图上拖选。';}
        };
        btn('close').onclick=()=>box.close();
        box.onclose=()=>{if (waiting) call('cancel').catch(()=>{});box.remove();};
        document.body.append(box);box.showModal();update();
        if (auto&&!btn('locate').disabled) btn('locate').click();
    }
    window.studioImages={bind,strip,encode,supported,wantsRow,editRow};
})();
