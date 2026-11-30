# -*- coding: utf-8 -*-
"""插件模板：复制整个 _template 文件夹，改 plugin.json 和本文件即可。

不需要改主程序，不需要编译。重启工具箱后自动出现在左侧图标栏。
"""
import tkinter as tk
from plugin_api import BasePlugin


class MyToolPlugin(BasePlugin):
    plugin_id = "my_tool"
    name = "我的工具"
    icon = "★"
    description = "示例插件"

    def build(self, parent):
        frame = tk.Frame(parent, bg="#151923")
        tk.Label(frame, text="这里是你的工具界面", bg="#151923", fg="#E6EAF2",
                 font=("Microsoft YaHei UI", 12)).pack(pady=40)
        return frame
