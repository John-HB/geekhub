# -*- coding: utf-8 -*-
"""插件接口与加载器。

新工具接入方式：在 plugins/ 下新建一个文件夹，放入 plugin.json 和 plugin.py，
重启工具箱即可自动出现。不需要修改主程序源码，不需要编译。
"""
from __future__ import annotations

import importlib.util
import inspect
import json
import os
import sys
from abc import ABC, abstractmethod
from typing import Dict, List, Optional

import tkinter as tk


class BasePlugin(ABC):
    """所有插件的基类。"""

    plugin_id: str = "unnamed"
    name: str = "未命名"
    icon: str = "•"
    description: str = ""
    version: str = "1.0"

    def __init__(self, host):
        self.host = host
        self.frame: Optional[tk.Frame] = None

    @abstractmethod
    def build(self, parent: tk.Widget) -> tk.Widget:
        """构建插件界面并返回根控件。"""
        raise NotImplementedError

    def on_show(self) -> None:
        """面板切到本插件时调用。"""
        pass

    def on_hide(self) -> None:
        """面板切走时调用。"""
        pass

    def on_close(self) -> None:
        """工具箱退出时调用，插件可在此保存状态。"""
        pass

    # 宿主提供的能力
    def log(self, msg: str) -> None:
        self.host.log(f"[{self.name}] {msg}")

    def notify(self, msg: str) -> None:
        self.host.notify(msg)


class LoadedPlugin:
    def __init__(self, meta: dict, instance: BasePlugin, path: str):
        self.meta = meta
        self.instance = instance
        self.path = path
        self.id = meta.get("id", instance.plugin_id)
        self.name = meta.get("name", instance.name)
        self.icon = meta.get("icon", instance.icon)
        self.description = meta.get("description", instance.description)
        self.order = meta.get("order", 100)
        self.frame: Optional[tk.Frame] = None


class PluginLoader:
    """扫描 plugins/ 目录并动态加载插件。"""

    def __init__(self, plugins_dir: str, host):
        self.plugins_dir = plugins_dir
        self.host = host
        self.plugins: List[LoadedPlugin] = []
        self.errors: List[str] = []

    def scan(self) -> List[LoadedPlugin]:
        self.plugins.clear()
        self.errors.clear()
        if not os.path.isdir(self.plugins_dir):
            self.errors.append(f"插件目录不存在：{self.plugins_dir}")
            return self.plugins

        for entry in sorted(os.listdir(self.plugins_dir)):
            folder = os.path.join(self.plugins_dir, entry)
            if entry.startswith("_") or not os.path.isdir(folder):
                continue
            meta_path = os.path.join(folder, "plugin.json")
            if not os.path.isfile(meta_path):
                continue
            try:
                with open(meta_path, encoding="utf-8") as fh:
                    meta = json.load(fh)
            except Exception as exc:
                self.errors.append(f"{entry}: plugin.json 解析失败 {exc}")
                continue
            if not meta.get("enabled", True):
                continue
            entry_file = meta.get("entry", "plugin.py")
            module_path = os.path.join(folder, entry_file)
            if not os.path.isfile(module_path):
                self.errors.append(f"{entry}: 缺少 {entry_file}")
                continue

            try:
                mod_name = f"geek_plugin_{entry}_{abs(hash(folder))}"
                spec = importlib.util.spec_from_file_location(mod_name, module_path)
                if spec is None or spec.loader is None:
                    raise RuntimeError("无法创建模块加载器")
                module = importlib.util.module_from_spec(spec)
                sys.modules[mod_name] = module
                spec.loader.exec_module(module)

                plugin_cls = None
                for obj in vars(module).values():
                    if (inspect.isclass(obj) and issubclass(obj, BasePlugin)
                            and obj is not BasePlugin):
                        plugin_cls = obj
                        break
                if plugin_cls is None:
                    raise RuntimeError("未找到 BasePlugin 的子类")

                instance = plugin_cls(self.host)
                self.plugins.append(LoadedPlugin(meta, instance, folder))
            except Exception as exc:
                self.errors.append(f"{entry}: 加载失败 {exc}")

        self.plugins.sort(key=lambda p: p.order)
        return self.plugins
