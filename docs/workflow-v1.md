# 三人聚智工作流协议 v1

效率插件在 plugin.json、Python 程序在 settings.json 中声明 workflow。沿用既有稳定 ID。编辑器的“处理文字”“处理文字与文件”会等待结果，“打开”只负责启动。自动触发器不会自动调用自定义程序。

## 文字模式

~~~json
{"workflow":{"version":1,"adapter":"text"}}
~~~

工作流将文字传给插件，收到新文字后保留已有文件列表。单步上限为 20000 个 JavaScript 字符单元。

- 工作室效率插件在内联脚本中提供 window.sjzTransform = text => text.trim()。
- Python 顶层提供 def sjz_transform(text)，返回字符串。宿主用当前解释器的隔离模式加载脚本。界面创建和任务启动放入 __main__ 分支。
- Rust 单文件读取完整 UTF-8 标准输入，通过标准输出写回文字。输出的换行会保留。没有明确协议的旧工作室 Rust 单文件也使用该方式。

## 数据模式

~~~json
{"workflow":{"version":1,"adapter":"json"}}
~~~

请求和返回使用相同结构。下例的 files 为空，实际可含本次输入的本地文件绝对路径。

~~~json
{"version":1,"text":"待处理文字","files":[]}
~~~

- 效率工具的 index.html 提供 window.sjzWorkflow(payload)，返回对象。运行环境是隐藏的独立沙箱页，使用内联脚本，不能依赖 Node、preload、外部脚本、网络请求或可见窗口。
- Python 目录插件在收到 --sjz-workflow 参数时从标准输入读取 JSON 并写回一个 JSON 对象。使用选定解释器的 -I 隔离模式。不要在标准输出混入日志或启动 GUI。
- Rust 包装插件在声明 json 后也通过标准输入和输出收发 JSON。默认生成的单文件使用文字模式，宿主不会安装 Cargo 依赖。

Python 入口示例

~~~python
import json
import sys

if __name__ == "__main__" and "--sjz-workflow" in sys.argv:
    data = json.load(sys.stdin)
    data["text"] = data["text"].upper()
    data["files"] = [p for p in data["files"] if p.lower().endswith(".txt")]
    print(json.dumps(data))
~~~

返回值只接受 version、text 和 files 三个字段。文件列表允许保留、重排或筛选本次输入，不能引入其他路径。另存文件、产生图片副本请使用编辑器中的对应步骤。协议不代替操作系统权限隔离，Python 和 Rust 具有用户权限。

## 检查和排错

先选一个明确的输入和预期结果，在“修改已有插件”中试运行已安装程序。插件退出异常、结果格式错误、超时或用户停止时，不继续后续步骤。工作流不会回滚插件自己造成的外部变化。取消或失败后，请核对已经写出的副本。
