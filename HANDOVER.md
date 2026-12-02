# modemat 维护文档

## 代码入口

| 路径 | 职责 |
| --- | --- |
| `htdocs/luci-static/resources/view/modemat/` | 总览、射频、小区、模组设置和 AT 终端 |
| `htdocs/luci-static/resources/protocol/qmicell.js` | LuCI 的 netifd 协议配置表单 |
| `root/usr/libexec/rpcd/modemat` | 列举和执行 ubus 方法 |
| `root/usr/share/modemat/at.sh`、`collect.sh` | 端口识别、AT 串行访问、采样和解析 |
| `root/lib/netifd/proto/qmicell.sh` | QMI 建连、地址上报、掉线恢复和会话释放 |
| `root/etc/uci-defaults/95-modemat` | 为符合条件的 PCIe 设备初始化 modem 接口 |

## 运行约定

- LuCI RPC 的方法表由可执行文件的 `list` 分支返回，读写权限以 `root/usr/share/rpcd/acl.d/luci-app-modemat.json` 为准。增删 RPC 时同时核对前端、方法表与 ACL。
- AT 端口与 QMI 拨号端口分开。前端并发请求共享后端 AT 锁，保留串行执行和超时。
- `uqmi -t` 使用毫秒。拨号结果按退出码判断，QMI packet handle 可能显示为负数。
- IPv4/IPv6 的 QMI client ID 和 packet handle 记录在 `/var/run/qmicell.<接口>.state`，供 teardown 释放。向 netifd 上报地址前清理之前解析响应用的 JSON 状态。
- `network.modem.auto` 控制自动拨号，手动挂断通过运行时 `qmicell.modem.hangup` 标记阻止看门狗重拨。开启自动拨号或手动重拨会清除标记。
- RM520N-GL AP 的已测固件会把频段值 `0` 解释为禁用对应制式。恢复全频段时，沿用后端定义的完整频段列表。
- 拨号配置保存在 `/etc/config/network`，端口和轮询配置在 `/etc/config/modemat`。会话状态和采样缓存放在运行时目录。

## 回归检查

1. 用 `ubus -v list modemat` 确认方法已注册。
2. 用 `ubus call modemat ports '{}'` 确认 QMI 和 AT 候选端口。
3. 拨号后以 `ifstatus modem` 核对地址、路由和 DNS，从 LAN 分别验证 IPv4 和 IPv6。
4. 手动挂断后核对总览显示断开，等待至少一轮看门狗检查。再测试手动重拨和开机自动拨号。
5. 修改 AT 或射频解析时，覆盖未注册、AT 超时及部分天线数据缺失的情况。
