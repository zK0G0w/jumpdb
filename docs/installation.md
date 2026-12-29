# 安装与维护

常规快速安装见 [README](../README.md#安装)。本文介绍脚本审阅、指定版本、手动安装、升级、卸载和系统拦截处理。

## 下载来源与平台

从本仓库的 [GitHub Releases](https://github.com/zK0G0w/jumpdb/releases) 下载。默认快速安装只选择最新稳定版；预发布版需指定标签。

| 系统与架构 | 压缩包 |
|---|---|
| macOS Apple Silicon | `jumpdb-darwin-arm64.tar.gz` |
| macOS Intel | `jumpdb-darwin-amd64.tar.gz` |
| Linux x86_64 | `jumpdb-linux-amd64.tar.gz` |
| Linux aarch64 | `jumpdb-linux-arm64.tar.gz` |
| Windows x64（Intel / AMD） | `jumpdb-windows-amd64.zip` |
| Windows ARM64 | `jumpdb-windows-arm64.zip` |

压缩包不含门户地址、配置或凭据。当前打包规则包含可执行文件、`README.md` 和 MIT 许可证文件 `LICENSE`；加入许可证之前的历史发布包不含 `LICENSE`。`SHA256SUMS` 记录六个压缩包的校验和，不包含安装脚本。校验和与压缩包来自同一 Release，只能发现下载损坏，不能独立证明来源。

## 审阅安装脚本

不希望使用管道直接执行下载内容时，可以先下载并审阅；也可以完全跳过脚本，按下文手动安装。

macOS 和 Linux：

```bash
curl -fsSLO https://github.com/zK0G0w/jumpdb/releases/latest/download/install.sh
less install.sh
sh install.sh
```

Windows PowerShell：

```powershell
Invoke-WebRequest https://github.com/zK0G0w/jumpdb/releases/latest/download/install.ps1 -OutFile install.ps1
Get-Content .\install.ps1
.\install.ps1
```

Windows 执行脚本可能受组织的执行策略限制；不要为安装工具擅自放宽公司安全策略，可改用手动安装。

## 指定版本与安装目录

以下以 `v0.3.2` 为固定版本示例，请换成你需要的已发布标签。预发布标签也可以使用。早于 `v0.3.2` 的版本不提供 Linux 包。

macOS 和 Linux：

```bash
curl -fsSL https://github.com/zK0G0w/jumpdb/releases/download/v0.3.2/install.sh | JUMPDB_VERSION=v0.3.2 sh
```

自定义目录必须是当前用户可写的绝对路径：

```bash
curl -fsSL https://github.com/zK0G0w/jumpdb/releases/latest/download/install.sh | JUMPDB_INSTALL_DIR="$HOME/bin" sh
```

Windows PowerShell：

```powershell
$env:JUMPDB_VERSION='v0.3.2'
irm https://github.com/zK0G0w/jumpdb/releases/download/v0.3.2/install.ps1 | iex
Remove-Item Env:JUMPDB_VERSION
```

自定义目录：

```powershell
$env:JUMPDB_INSTALL_DIR="$env:USERPROFILE\bin"
irm https://github.com/zK0G0w/jumpdb/releases/latest/download/install.ps1 | iex
Remove-Item Env:JUMPDB_INSTALL_DIR
```

PowerShell 环境变量在当前会话持续生效，示例在安装后移除；若你原先已设置这些变量，请按需要恢复原值。

## 手动安装

### macOS

在 Releases 中下载与你架构对应的压缩包和同一版本的 `SHA256SUMS`，放在同一目录。`uname -m` 显示 `arm64` 对应 Apple Silicon，`x86_64` 对应 Intel；Rosetta 终端可能显示 `x86_64`，Apple Silicon 机器仍应选择 arm64 包，快速安装脚本会自动处理这种情况。

以 Apple Silicon 为例，校验通过后再继续解压和安装：

```bash
shasum -a 256 -c --ignore-missing SHA256SUMS
```

```bash
tar -xzf jumpdb-darwin-arm64.tar.gz
mkdir -p ~/.local/bin
mv jumpdb ~/.local/bin/
```

Intel 使用 `jumpdb-darwin-amd64.tar.gz`。若安装目录不在 `PATH`，按 [README](../README.md#macos-和-linux) 配置；最后运行 `jumpdb version` 确认。

### Linux

下载对应架构的压缩包和同版本的 `SHA256SUMS`。以下以 `uname -m` 输出 `x86_64` 为例；`aarch64` 改用 `jumpdb-linux-arm64.tar.gz`。确认对应文件的校验结果为 `OK` 后再安装。

```bash
sha256sum --check --ignore-missing SHA256SUMS
```

```bash
mkdir -p ~/.local/bin
tar -xzf jumpdb-linux-amd64.tar.gz -C ~/.local/bin jumpdb
~/.local/bin/jumpdb version
```

### WSL 2

在 WSL 2 的 Linux 终端中使用 Linux 安装命令，无需专用包。建议将配置保留在 Linux 主目录；`/mnt/c` 等 Windows 挂载目录可能无法保持配置文件所需的 `0600` 权限。WSL 和 Windows 原生版本默认不共用配置。

若使用 Windows 浏览器，可在 WSL 中运行 `jumpdb ui --no-open`，在本机浏览器打开终端给出的完整地址，不要分享该地址。控制页和隧道都只监听 `127.0.0.1`，Windows 浏览器及数据库客户端能否访问取决于 WSL 的 localhost 转发和端口占用。若无法访问，可直接在 Windows 运行原生版。WSL 2 尚未实机验证。

### Windows

下载与你架构对应的 zip 和同一版本的 `SHA256SUMS`，放在同一目录。以下以 x64 为例；ARM64 改用 `jumpdb-windows-arm64.zip`。

先计算哈希，与 `SHA256SUMS` 中对应文件名的记录比较，完全一致后再继续解压：

```powershell
(Get-FileHash jumpdb-windows-amd64.zip -Algorithm SHA256).Hash
Get-Content .\SHA256SUMS
```

```powershell
Expand-Archive jumpdb-windows-amd64.zip -DestinationPath "$env:LOCALAPPDATA\Programs\jumpdb"
```

在“环境变量”设置中把 `%LOCALAPPDATA%\Programs\jumpdb` 加入当前用户的 `Path`，重新打开终端并运行 `jumpdb version`。手动升级已有安装时，先退出运行中的 `jumpdb`，再替换可执行文件。

## 系统安全提示

- **macOS**：发布产物没有 Developer ID 签名和公证。浏览器下载的文件可能带隔离属性，导致系统提示无法验证开发者。确认来源可信且组织策略允许后，可以在“系统设置 → 隐私与安全性”中使用“仍要打开”。快速安装脚本不会主动移除隔离属性，也不承诺安装后不会被拦截。
- **Windows**：产物没有代码签名，可能被 SmartScreen 或企业策略拦截。安装脚本不会执行 `Unblock-File`。
- **公司管理设备**：遵循组织策略，不以关闭安全防护作为安装步骤。

## 升级

重新运行快速安装命令即可。脚本校验下载内容并确认新程序能运行后再替换旧文件，不读取或修改 jumpdb 配置。已运行的旧进程不会因此切换到新版本；请停止隧道并重新启动程序。

macOS 和 Linux 使用原子替换。Windows 会先重命名运行中的旧文件，无法立即删除时留到下次安装清理。其他已打开的 Windows 终端需要重开，才能看到更新后的用户 `PATH`。

降级前注意：不支持资源列表或主题字段的旧版本，会拒绝读取包含这些字段的配置；不要假定只替换二进制即可安全降级。

## 卸载

1. 停止所有运行中的 `jumpdb` 进程。
2. macOS 和 Linux 删除已安装的可执行文件，默认是 `~/.local/bin/jumpdb`；Windows 删除 `%LOCALAPPDATA%\Programs\jumpdb`，并从当前用户 `Path` 中移除对应目录。自定义安装目录请按实际位置处理。
3. 配置默认保留，不会随二进制一起删除。若决定彻底清理，再手动删除配置目录；其中含明文 Token 和密钥，备份也需妥善处理。

默认配置目录：macOS 和 Linux 为 `~/.config/jumpdb`，Windows 为 `%USERPROFILE%\.config\jumpdb`。若设置了绝对路径的 `XDG_CONFIG_HOME`，请检查该目录下的 `jumpdb`，不要误删其他应用的数据。
