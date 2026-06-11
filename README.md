# 3D Tiles Downloader

一个完整的 3D Tiles（`tileset.json`）全量模型下载器。

## 功能特性

- 递归遍历 3D Tiles 树状层级结构
- 支持 3D Tiles 1.0 和 1.1 版本
- 处理外部嵌套的子 tileset.json
- 并发控制（避免服务器封禁）
- 断点续传（避免重复下载）
- 查询字符串鉴权处理
- 流式下载处理大文件
- 重试机制
- 下载完成后自动验证完整性

## 安装

```bash
npm install
```

全局安装（可选）：
```bash
npm link
```

## 命令行使用

### 基本用法

```bash
node cli.js <tileset-url>
```

### 完整示例

```bash
# 使用默认配置
node cli.js "https://example.com/model/tileset.json"

# 指定输出目录
node cli.js "https://example.com/model/tileset.json" -o ./my_model

# 调整并发数
node cli.js "https://example.com/model/tileset.json" -c 20

# 带签名的 URL
node cli.js "https://example.com/model/tileset.json?token=xxx" -o ./output
```

### 命令行参数

| 参数 | 说明 | 默认值 |
|------|------|--------|
| `<tileset-url>` | tileset.json 的完整 URL（必需） | - |
| `-o, --output <dir>` | 输出目录 | `./downloaded_tiles` |
| `-c, --concurrency <n>` | 并发下载数 | `10` |
| `-r, --retries <n>` | 失败重试次数 | `3` |
| `-t, --timeout <ms>` | 单文件下载超时时间 | `30000` |
| `-h, --help` | 显示帮助信息 | - |

### 全局安装后使用

```bash
# 安装
npm link

# 使用
3dtiles-download "https://example.com/model/tileset.json" -o ./output
```

## 编程接口

```javascript
import TilesetDownloader from './downloader.js';

const downloader = new TilesetDownloader({
    outputDir: './downloaded_tiles',
    concurrency: 15,
    retries: 3,
    timeout: 30000
});

await downloader.start('https://example.com/models/city/tileset.json');
```

### 配置选项

| 选项 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `outputDir` | string | `./downloaded_tiles` | 输出目录 |
| `concurrency` | number | `10` | 并发下载数 |
| `retries` | number | `3` | 失败重试次数 |
| `timeout` | number | `30000` | 单文件下载超时时间（ms） |

## 项目结构

```
3dtiles-downloader/
├── cli.js                 # CLI 入口
├── downloader.js          # 核心下载器类
├── example.js             # 使用示例
├── package.json           # 项目配置
├── test/                  # 测试目录
│   └── downloader.test.js
├── README.md              # 项目文档
└── IMPLEMENTATION.md      # 实现文档（用于迁移）
```

## 技术栈

- Node.js (v18+)
- axios - HTTP 请求
- fs-extra - 文件操作
- p-queue - 并发控制

## 实现文档

详细的实现逻辑和迁移指南请参考 [IMPLEMENTATION.md](./IMPLEMENTATION.md)

## 许可证

MIT
