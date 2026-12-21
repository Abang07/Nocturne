# Pakai: python ganti_logo.py ~/storage/downloads/logo.png [#warnabackground]
# Jalankan dari folder repo (yang berisi folder android). Perlu: pkg install python python-pillow
import sys, os
from PIL import Image

if len(sys.argv) < 2:
    sys.exit("Pakai: python ganti_logo.py path/logo.png [#rrggbb]")
res = "android/app/src/main/res/drawable-nodpi"
if not os.path.isdir(res):
    sys.exit("Jalankan dari folder repo (yang ada folder android).")

im = Image.open(sys.argv[1]).convert("RGBA")
w, h = im.size
m = min(w, h)
l, t = (w - m) // 2, (h - m) // 2
im = im.crop((l, t, l + m, t + m))

S = 432
inner = int(S * 0.66)  # area aman ikon adaptif
fg = Image.new("RGBA", (S, S), (0, 0, 0, 0))
logo = im.resize((inner, inner), Image.LANCZOS)
fg.paste(logo, ((S - inner) // 2, (S - inner) // 2), logo)
fg.save(res + "/ic_fg.png")

if len(sys.argv) > 2:
    c = sys.argv[2].lstrip("#")
    bg = tuple(int(c[i:i + 2], 16) for i in (0, 2, 4))
else:
    px = im.getpixel((2, 2))
    bg = px[:3] if px[3] > 200 else (11, 13, 23)  # warna sudut logo, atau gelap
Image.new("RGB", (S, S), bg).save(res + "/ic_bg.png")
print("Selesai. Warna latar:", bg, "-> sekarang git add, commit, push lalu tunggu build.")
