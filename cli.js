#!/usr/bin/env node

import { parseArgs } from 'node:util';
import TilesetDownloader from './downloader.js';

const helpText = `
3D Tiles Downloader - 下载完整的 3D Tiles 模型

用法:
  3dtiles-download <tileset-url> [选项]

参数:
  tileset-url              tileset.json 的完整 URL (必需)

选项:
  -o, --output <dir>       输出目录 (默认: ./downloaded_tiles)
  -c, --concurrency <n>    并发下载数 (默认: 10)
  -r, --retries <n>        失败重试次数 (默认: 3)
  -t, --timeout <ms>       单文件下载超时时间，毫秒 (默认: 30000)
  -b, --batch-size <n>     每批下载的分片数量 (默认: 5)
  -i, --interval <ms>      每个分片下载的间隔时间，毫秒 (默认: 100)
  -h, --help               显示帮助信息

示例:
  3dtiles-download https://example.com/model/tileset.json
  3dtiles-download https://example.com/model/tileset.json -o ./my_model -b 10 -i 200
  3dtiles-download "https://example.com/model/tileset.json?token=xxx" -o ./output
`;

function parseCliArgs() {
    const { values, positionals } = parseArgs({
        options: {
            output: { type: 'string', short: 'o' },
            concurrency: { type: 'string', short: 'c' },
            retries: { type: 'string', short: 'r' },
            timeout: { type: 'string', short: 't' },
            'batch-size': { type: 'string', short: 'b' },
            interval: { type: 'string', short: 'i' },
            help: { type: 'boolean', short: 'h' },
        },
        strict: true,
        allowPositionals: true,
    });

    if (values.help) {
        console.log(helpText);
        process.exit(0);
    }

    if (positionals.length === 0) {
        console.error('错误: 请提供 tileset.json 的 URL');
        console.log(helpText);
        process.exit(1);
    }

    const url = positionals[0];

    try {
        new URL(url);
    } catch {
        console.error(`错误: 无效的 URL - ${url}`);
        process.exit(1);
    }

    return {
        url,
        outputDir: values.output || './downloaded_tiles',
        concurrency: parseInt(values.concurrency || '10', 10),
        retries: parseInt(values.retries || '3', 10),
        timeout: parseInt(values.timeout || '30000', 10),
        batchSize: parseInt(values['batch-size'] || '5', 10),
        interval: parseInt(values.interval || '100', 10),
    };
}

async function main() {
    const config = parseCliArgs();

    console.log('========================================');
    console.log('  3D Tiles Downloader');
    console.log('========================================');
    console.log(`URL:        ${config.url}`);
    console.log(`输出目录:   ${config.outputDir}`);
    console.log(`并发数:     ${config.concurrency}`);
    console.log(`重试次数:   ${config.retries}`);
    console.log(`超时时间:   ${config.timeout}ms`);
    console.log(`每批数量:   ${config.batchSize}`);
    console.log(`间隔时间:   ${config.interval}ms`);
    console.log('========================================\n');

    const downloader = new TilesetDownloader({
        outputDir: config.outputDir,
        concurrency: config.concurrency,
        retries: config.retries,
        timeout: config.timeout,
        batchSize: config.batchSize,
        interval: config.interval,
    });

    const startTime = Date.now();

    try {
        await downloader.start(config.url);
        const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
        console.log(`\n完成! 耗时: ${elapsed} 秒`);
    } catch (error) {
        console.error(`\n下载失败: ${error.message}`);
        process.exit(1);
    }
}

main();