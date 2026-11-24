# 反代「吞掉 Range」修复单（2026-11-24）

> 对象：部署机上的 nginx / openresty（线上 `aivideo-demo-b.whaletv.com` 实测 `server: openresty`）。
> 代码不用改，也不必重出成片；改完 `nginx -s reload` 即可。

## 1. 现象（用户看到的）

- 剪辑台中间预览整块黑，素材/时间线/音轨都正常；底部有时弹
  「预览取不到画面（HTTP 200 video/mp4；readyState=0；video 错误=none；…）」。
- 同一个视频「有时能播、有时不能」，文件越大越容易黑。
- 库页/原生播放器等久一点还能播，剪辑台却直接判失败。

## 2. 判定（一条命令，30 秒）

```bash
# 本机直连后端：期望 206 + Content-Range
curl -s -o /dev/null -D - -H 'Range: bytes=0-1' http://127.0.0.1:3001/login.html

# 经过反代：期望同样是 206；若返回 200 + 完整 content-length，就是本单
curl -s -o /dev/null -D - -H 'Range: bytes=0-1' https://aivideo-demo-b.whaletv.com/login.html
```

实测（2026-11-24）：本机 `206 bytes=100 / 30920`，线上 `200 content-length: 30920`。
说明**反代没有把 `Range` 交给后端**（后端 Express/send 本身支持分片）。

## 3. 修复（加在站点 `location /` 或反代到 3001 的 location 里）

```nginx
# 透传分片请求头（有的 WAF/防盗链模块会清空它们，必须放在最靠近 proxy_pass 的位置）
proxy_set_header Range $http_range;
proxy_set_header If-Range $http_if_range;

# 如果这个 location 开了 proxy_cache：让缓存也能响应分片
# proxy_force_ranges on;
```

若站点前面还有一层 CDN/WAF（openresty 之外），那一层同样要允许 `Range` 与 `If-Range` 通过。

## 4. 验收（必须看到 206）

```bash
curl -s -o /dev/null -D - -H 'Range: bytes=0-1' https://aivideo-demo-b.whaletv.com/login.html
# 期望：HTTP/1.1 206 / Content-Range: bytes 0-1/30920

curl -s -o /dev/null -D - -H 'Range: bytes=0-1' https://aivideo-demo-b.whaletv.com/output/<任一成片>.mp4
# 期望：206 + Content-Range（需带登录 cookie；未登录 401 属正常，见登录墙）
```

浏览器侧：剪辑台打开同一条成片 → DevTools → Network 里该 mp4 应是 **206**，首帧 < 2s。

## 5. 注意

- 不要把 `video/mp4` 加进任何 gzip/brotli 规则。
- 不要在媒体路径上加 `proxy_buffering off` 之外的改写（如 `sub_filter`、`more_clear_input_headers Range`）。
- `proxy_cache` 场景必须配 `proxy_force_ranges on`，否则缓存会退化成 200 全量。
- 该修复与「出片 faststart」互不替代：
  - 反代修好 → 所有文件（含历史片）都能跳读、拖进度条；
  - 出片 faststart（已改代码）→ 即使换到不支持分片的环境也能秒开。
