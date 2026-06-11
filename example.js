import TilesetDownloader from './downloader.js';

// 使用示例
async function main() {
    const downloader = new TilesetDownloader({
        outputDir: './my_model_data',
        concurrency: 15
    });

    try {
        await downloader.start('https://ds-rebuild-prod-1301434080.cos.ap-guangzhou.myqcloud.com/model/202506/1934564209874436097/b3dm/tileset.json?sign=q-sign-algorithm%3Dsha1%26q-ak%3DAKIDZ0DC5lCPN9gz4xb0B7yb1DKDrGRN5Yn5%26q-sign-time%3D1781175600%3B1781262000%26q-key-time%3D1781175600%3B1781262000%26q-header-list%3Dhost%26q-url-param-list%3D%26q-signature%3Dc5b343512fed73fd4bcaf179cc65fb0b8ab860d0');
        console.log('下载完成！');
    } catch (error) {
        console.error('下载失败:', error.message);
    }
}

main();