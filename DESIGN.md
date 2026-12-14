# Thiết kế Hệ thống Làm Phim Hoạt Hình 2D (SVG-First + LLM Art Director & Motion Programmer)

Tài liệu thiết kế kiến trúc kỹ thuật cho công cụ chuyển đổi **1 hình ảnh nhân vật 2D (phong cách vector phẳng)** + **mô tả hành động** (ví dụ: *"khoanh tay trước ngực"*) thành **chuỗi frames PNG / video MP4** kết xuất tăng tốc GPU, với kiến trúc trung gian (`Rig` + `Timeline IR`) sẵn sàng mở rộng sang SVG tương tác, Lottie và Rive.

---

## 1. Mục tiêu & Ràng buộc thiết kế

| Tiêu chí | Quyết định thiết kế | Lý do |
| :--- | :--- | :--- |
| **Phong cách đầu vào** | Nhân vật vector phẳng đơn giản (cartoon / chibi / infographic, mảng màu phẳng, viền nét rõ) | Dễ phân tách lớp ngữ nghĩa và giữ đường nét SVG sắc nét tuyệt đối |
| **Đầu ra hiện tại** | Chuỗi ảnh `PNG` (`frames/*.png`) + Video `MP4` / `WebM` | Phục vụ dựng phim trực tiếp, kiểm soát chất lượng từng frame |
| **Khả năng mở rộng** | Tách rời **Timeline IR** khỏi **Exporter** | Dễ bổ sung exporter sang `SVG+GSAP`, `Lottie`, `Rive`, `Sprite Sheet` |
| **Xử lý AI** | Cloud Models (LLM/VLM + Image Edit như Nano Banana) | Giảm yêu cầu model nặng trên máy, giải quyết bài toán Inpainting vùng bị che và tham chiếu tư thế đích |
| **Kết xuất (Render)** | Tăng tốc trên **GPU** (Headless Chromium GPU/WebGL/Canvas + FFmpeg `h264_nvenc`) | Đạt tốc độ rasterize SVG cao, mã hóa video bằng phần cứng NVIDIA NVENC |

---

## 2. Kiến trúc tổng thể (5 Tầng)

```text
+-----------------------------------------------------------------------+
| 1. ASSET INGESTION & SEMANTIC DECOMPOSER (Cloud + Local Vectorizer)   |
|    Input Image -> Segmentation + Cloud Inpaint (Nano Banana)          |
|    -> Clean Vector Parts (<g id="...">) + Auto-Rig (rig.json)         |
+-----------------------------------------------------------------------+
                                    |
                                    v
+-----------------------------------------------------------------------+
| 2. TARGET POSE GUIDANCE (Optional for complex 2.5D actions)           |
|    Nano Banana generates reference image of same character doing pose |
+-----------------------------------------------------------------------+
                                    |
                                    v
+-----------------------------------------------------------------------+
| 3. LLM ART DIRECTOR & MOTION PROGRAMMER                               |
|    • Art Director (VLM): Input + Ref + rig.json -> Beat Sheet         |
|    • Motion Programmer (LLM): Beat Sheet -> timeline_ir.json          |
|    • VLM Visual Critic: Inspect 4-5 preview frames -> Refine IR       |
+-----------------------------------------------------------------------+
                                    |
                                    v
+-----------------------------------------------------------------------+
| 4. KINEMATIC & TIMELINE EVALUATOR (Deterministic Core)                |
|    • 2-Bone IK Solver (shoulder -> elbow -> wrist)                    |
|    • FK Interpolation + Cubic-Bezier Easing + Foreshortening Scale    |
|    • Dynamic Z-Order & Part-Variant Swap                              |
+-----------------------------------------------------------------------+
                                    |
                                    v
+-----------------------------------------------------------------------+
| 5. GPU RENDERER & MULTI-FORMAT EXPORTERS                              |
|    • Current: GPU Chromium/Skia -> PNG Sequence -> FFmpeg NVENC MP4   |
|    • Extensible: SVG+GSAP Exporter, Lottie JSON Exporter, Rive        |
+-----------------------------------------------------------------------+
```

---

## 3. Cấu trúc dữ liệu chuẩn (Intermediate Representation)

Việc tách **Rig Schema** (`rig.json`) và **Timeline IR** (`timeline_ir.json`) khỏi định dạng xuất là nguyên tắc cốt lõi của hệ thống:
- **LLM không bao giờ viết trực tiếp tọa độ `<path d="...">` thô** (rất dễ sai hình học).
- **LLM chỉ lập trình trên không gian khớp xương & sự kiện lớp (`rig` + `timeline_ir`).**

### 3.1. `rig.json` — Đặc tả khung xương & bộ phận nhân vật

```json
{
  "version": "1.0",
  "character_id": "input1",
  "canvas": { "width": 512, "height": 512, "viewBox": "0 0 512 512" },
  "root": "body_root",
  "default_z_order": [
    "arm_right_upper", "arm_right_forearm", "hand_right",
    "leg_left", "leg_right",
    "torso",
    "head",
    "arm_left_upper", "arm_left_forearm", "hand_left"
  ],
  "bones": {
    "body_root": { "parent": null, "pivot": [256, 400], "part": null },
    "torso":     { "parent": "body_root", "pivot": [256, 360], "part": "torso" },
    "head":      { "parent": "torso", "pivot": [256, 210], "part": "head" },
    "arm_left_upper": {
      "parent": "torso",
      "pivot": [140, 235],
      "length": 62,
      "rest_angle_deg": 105,
      "part": "arm_left_upper"
    },
    "arm_left_forearm": {
      "parent": "arm_left_upper",
      "pivot": [125, 295],
      "length": 55,
      "rest_angle_deg": 80,
      "part": "arm_left_forearm"
    },
    "hand_left": {
      "parent": "arm_left_forearm",
      "pivot": [120, 345],
      "part": "hand_left",
      "variants": ["default", "tucked"]
    }
  },
  "ik_chains": {
    "left_arm":  { "upper": "arm_left_upper", "lower": "arm_left_forearm", "effector": "hand_left", "bend_dir": -1 },
    "right_arm": { "upper": "arm_right_upper", "lower": "arm_right_forearm", "effector": "hand_right", "bend_dir": 1 }
  }
}
```

### 3.2. `timeline_ir.json` — Ngôn ngữ chuyển động trung gian

```json
{
  "version": "1.0",
  "character_id": "input1",
  "action": "khoanh tay trước ngực",
  "fps": 30,
  "duration": 1.6,
  "storyboard": [
    { "beat": "anticipation", "t_start": 0.0, "t_end": 0.25, "note": "Hơi nhún thân, nhấc nhẹ hai tay lấy đà" },
    { "beat": "cross_arms",   "t_start": 0.25, "t_end": 0.95, "note": "Đưa tay phải vào trước, tay trái đè lên trên" },
    { "beat": "settle",       "t_start": 0.95, "t_end": 1.6,  "note": "Siết nhẹ khuỷu tay, gật nhẹ đầu tự tin" }
  ],
  "tracks": {
    "torso": [
      { "t": 0.0,  "dy": 0, "rot": 0, "sx": 1.0, "sy": 1.0, "ease": "easeInOut" },
      { "t": 0.25, "dy": 6, "rot": -2, "sx": 1.02, "sy": 0.97, "ease": "easeOut" },
      { "t": 0.95, "dy": -3, "rot": 1.5, "sx": 0.99, "sy": 1.01, "ease": "easeOutBack" },
      { "t": 1.6,  "dy": 0, "rot": 0, "sx": 1.0, "sy": 1.0, "ease": "easeInOut" }
    ]
  },
  "ik_tracks": {
    "right_arm": [
      { "t": 0.0,  "target": [380, 340], "hand_rot": 0, "lower_sx": 1.0, "ease": "easeInOut" },
      { "t": 0.25, "target": [395, 325], "hand_rot": -10, "lower_sx": 1.0, "ease": "easeOut" },
      { "t": 0.90, "target": [195, 285], "hand_rot": -65, "lower_sx": 0.85, "ease": "easeInOutCubic" },
      { "t": 1.6,  "target": [200, 288], "hand_rot": -65, "lower_sx": 0.85, "ease": "easeOut" }
    ]
  },
  "z_order_events": [
    { "t": 0.0,  "order": ["torso", "arm_right_upper", "arm_right_forearm", "hand_right", "head", "arm_left_upper", "arm_left_forearm", "hand_left"] },
    { "t": 0.45, "order": ["torso", "arm_right_upper", "arm_left_upper", "arm_right_forearm", "hand_right", "arm_left_forearm", "hand_left", "head"] }
  ],
  "part_swap_events": [
    { "t": 0.78, "bone": "hand_right", "variant": "tucked" }
  ]
}
```

---

## 4. Chi tiết các bài toán kỹ thuật & Giải pháp

### 4.1. Phân tách bộ phận & Inpainting (Asset Ingestion)
Với ảnh nhân vật 2D phẳng (ví dụ nhân vật trong `assets/input1.jpg` và `assets/input2.jpg`):
- **Thách thức:** Hai cánh tay thường chạm vào thân hoặc dính liền mảng màu đen (như gấu trúc `input2.jpg`), làm che mất đường viền thân phía sau.
- **Quy trình:**
  1. **Tách nền & phân vùng màu/thành phần:** Xác định mặt nạ từng bộ phận chính (`head`, `torso`, `left_arm`, `right_arm`, `legs`).
  2. **Inpainting phần thân bị che:** Sử dụng Cloud Image Edit (Nano Banana) hoặc nội suy đường viền vector để khôi phục phần `torso` hoàn chỉnh khi tay giơ lên.
  3. **Vector hóa sạch từng part:** Chuyển từng bộ phận thành `<g id="part_name">` chứa các `<path>` SVG gọn nhẹ, chuẩn hóa về chung một hệ tọa độ `viewBox`.

### 4.2. Giải quyết động tác 2.5D "Khoanh tay trước ngực"
1. **Phân lớp đan xen (`z_order_events`):** Tách tối thiểu `upper_arm`, `forearm`, `hand` để cẳng tay trái đè trên cẳng tay phải trong khi bàn tay có thể luồn xuống dưới bắp tay đối diện.
2. **2-Bone IK Solver:** Giải góc vai $\theta_1$ và góc khuỷu $\theta_2$ từ tọa độ mục tiêu cổ tay $(x, y)$ theo định lý cosin:
   $$\cos(\theta_2) = \frac{d^2 - L_1^2 - L_2^2}{2 L_1 L_2}$$
   Nhờ đó tay không bị co giãn chiều dài bất hợp lý và khớp khuỷu luôn bám chặt khớp vai.
3. **Foreshortening & Squash/Stretch:** Cho phép điều chỉnh `sx`/`sy` nhẹ trên cẳng tay khi tay hướng ra phía trước camera, và thêm `anticipation` / `overshoot` trên thân và đầu để chuyển động có lực.

### 4.3. Vòng lặp LLM Art Director $\rightarrow$ Motion Programmer $\rightarrow$ VLM Critic
- **Prompt phân tầng (Decomposed Prompting):**
  - *Bước 1 (Art Director):* Nhận ảnh nhân vật + `rig.json` + yêu cầu hành động $\rightarrow$ trả về `storyboard` các pha hành động và quy tắc xếp lớp `z-order`.
  - *Bước 2 (Motion Programmer):* Chuyển `storyboard` thành `timeline_ir.json` dựa trên kích thước `canvas` và tọa độ `pivot` thực tế của `rig.json`.
  - *Bước 3 (VLM Visual Critic):* Hệ thống render 5 frame đại diện (`0%`, `25%`, `50%`, `75%`, `100%`) ghép thành 1 ảnh strip gửi lại VLM chấm lỗi hình học, tự sửa tối đa 2 vòng trước khi render full frames.
- **Chế độ Fallback Offline:** Khi chưa cấu hình API key cloud, hệ thống cung cấp bộ **Procedural Motion Planner** sinh `timeline_ir.json` dựa trên tỷ lệ khớp động trong `rig.json` (tính tọa độ ngực, vai, tầm với tự động theo từng nhân vật).

### 4.4. Pipeline Render GPU & Định dạng mở rộng
- **Render Frame trên GPU:** Sử dụng Headless Chromium cấu hình tăng tốc GPU (`--use-gl=angle`, `--use-angle=vulkan/gl`, `--enable-webgl`) kết hợp HTML/SVG compositor để rasterize vector mượt với khử răng cưa phần cứng; fallback tự động sang `@resvg/resvg-js` nếu môi trường không hỗ trợ Vulkan/X11 headless.
- **Mã hóa Video GPU:** Gọi `ffmpeg` với `h264_nvenc` (RTX 3060) để nén chuỗi PNG thành `MP4` (yuv420p) tốc độ cao, fallback sang `libx264` nếu cần.
- **Mở rộng định dạng:** Vì toàn bộ logic hoạt hình nằm ở `timeline_ir.json`, các exporter sau này (`svg_gsap.js`, `lottie_exporter.js`) chỉ cần duyệt qua cùng bộ keyframes đó.

---

## 5. Cấu trúc thư mục dự án

```text
cartoon/
├── DESIGN.md                  # Tài liệu thiết kế này
├── package.json
├── .env.example               # GEMINI_API_KEY, RENDER_BACKEND=gpu|resvg
├── assets/                    # Ảnh nhân vật gốc (input1.jpg, input2.jpg)
├── rigs/                      # Nhân vật đã tách lớp SVG + rig.json
├── src/
│   ├── cli.js                 # Lệnh: rig | animate | render | export-svg
│   ├── core/
│   │   ├── easing.js          # Easing & nội suy
│   │   ├── ik.js              # Giải 2-Bone IK & biến đổi phân cấp xương
│   │   ├── evaluator.js       # Đánh giá Timeline IR tại thời điểm t
│   │   └── svg_composer.js    # Lắp SVG từng frame với z-order động
│   ├── cloud/
│   │   ├── gemini_client.js   # Gọi Gemini LLM/VLM & Nano Banana API
│   │   ├── art_director.js    # Art Director + Motion Programmer + VLM Critic
│   │   └── motion_planner.js  # Planner theo tỷ lệ rig (dùng khi offline/fallback)
│   ├── ingest/
│   │   └── decomposer.js      # Tách lớp, vector hóa & sinh rig.json từ assets
│   ├── render/
│   │   ├── gpu_renderer.js    # Render SVG -> PNG sequence (GPU Chromium / Resvg)
│   │   └── video_exporter.js  # FFmpeg h264_nvenc / libx264 -> MP4
│   └── exporters/
│       └── svg_gsap.js        # Exporter mở rộng: xuất Animated SVG chạy web
└── output/                    # Kết quả: frames/*.png, *.mp4, *.svg, timeline_ir.json
```

---

## 6. Lộ trình triển khai

1. **Giai đoạn 1 (Hiện tại):** Xây dựng lõi `ik.js`, `evaluator.js`, `svg_composer.js`, `gpu_renderer.js` (GPU + FFmpeg NVENC), `art_director.js` (hỗ trợ Gemini/Nano Banana cloud + planner thích ứng theo rig), tách & rig `input1.jpg` và `input2.jpg`, xuất thử nghiệm các motion (`cross_arms`, `wave`, `happy_bounce`) thành PNG frames + MP4 + Animated SVG.
2. **Giai đoạn 2:** Hoàn thiện pipeline auto-inpaint & auto-segmentation hoàn toàn tự động qua Cloud Image Model cho ảnh đầu vào bất kỳ.
3. **Giai đoạn 3:** Bổ sung Web Preview UI để kéo chỉnh `pivot` và `timeline_ir.json` trực quan.
4. **Giai đoạn 4:** Hoàn thiện `Lottie` và `Rive` exporters từ `timeline_ir.json`.
