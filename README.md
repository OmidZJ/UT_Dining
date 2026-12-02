# UT Dining — نمای یکپارچه رزروهای سامانه تغذیه دانشگاه تهران

افزونه مرورگر (Chrome / Edge) و ابزار موبایلی برای صفحه رزرو سامانه تغذیه دانشگاه تهران ([`dining2.ut.ac.ir/Reserves`](https://dining2.ut.ac.ir/Reserves)).

در سامانه تغذیه دانشگاه تهران، هر بار فقط رزروهای **همان سلف/رستوران انتخاب‌شده** نمایش داده می‌شود. این ابزار تمام سلف‌ها و رستوران‌های شما را هم‌زمان بررسی می‌کند و کل برنامه هفتگی را یکجا نشان می‌دهد.

## امکانات
- **نمای یکپارچه ۷ روز هفته:** نمایش تمام وعده‌ها (صبحانه، ناهار، شام) همراه با نام سلف، نام غذا و پرش مستقیم با کلیک به همان سلف.
- **اصلاح جدول کوچک (`ش ۱ ۲ ۳ ۴ ۵ ج`):** نمایش همه سلف‌ها با تفکیک **پُر** (سلف فعلی) و **کادردار** (سایر سلف‌ها)، به‌همراه تولتیپ جزئیات غذاها و دکمه سوییچ بین «همه سلف‌ها» و «فقط سلف فعلی».
- **رنگ‌بندی شفاف وضعیت‌ها:** **سبز** (دریافت شده)، **قرمز** (دریافت نشده)، **نارنجی** (در انتظار تحویل)، **آبی** (رزرو باز / فرستاده نشده).
- **تغییر مستقیم هفته و فیلتر گروه‌ها:** جابه‌جایی سریع بین «هفته قبل»، «هفته جاری» و «هفته بعد» حتی قبل از انتخاب سلف، به همراه امکان حذف گروه‌های غیرضروری برای اسکن سریع‌تر.
- **پاپ‌آپ اکستنشن و فونت فارسی:** همراه با فونت آفلاین `Vazirmatn` و کش هوشمند.

---

## نصب روی کامپیوتر (Chrome / Edge)
1. مخزن را دانلود (**Code → Download ZIP** و Extract) یا کلون کنید:
   ```bash
   git clone https://github.com/OmidZJ/Ut_Dining.git
   ```
2. در مرورگر وارد `chrome://extensions` (یا `edge://extensions`) شوید و **Developer mode** را روشن کنید.
3. روی **Load unpacked** بزنید و پوشه `Ut_Dining` را انتخاب کنید.
4. وارد [`dining2.ut.ac.ir/Reserves`](https://dining2.ut.ac.ir/Reserves) شوید.

---

## نصب روی گوشی اندروید (روش پیشنهادی: Bookmarklet در Chrome عادی)

بدون نیاز به نصب هیچ مرورگر یا افزونه اضافی، مستقیم داخل **Google Chrome** گوشی اجرا می‌شود:

1. کد کوتاه زیر را کپی کنید:
   ```js
   javascript:(()=>{if(window.__UTD_REFRESH__){window.__UTD_REFRESH__();return;}const s=document.createElement('script');s.src='https://cdn.jsdelivr.net/gh/OmidZJ/Ut_Dining@main/dist/ut-dining-unified.user.js?t='+Date.now();document.head.appendChild(s);})();
   ```
   *(اگر با کامپیوتر روی اکانت گوگل خود Sync هستید، می‌توانید فایل `dist/install-bookmarklet.html` را در Chrome دسکتاپ باز کنید و دکمه `UT Dining` را مستقیم به نوار بوکمارک بکشید تا خودکار به گوشی منتقل شود.)*
2. در Chrome گوشی یک صفحه (مثلاً همین صفحه رزرو) را با منوی **⋮ ← ★** بوکمارک کنید.
3. از بخش **Bookmarks** روی **⋮** کنار همان بوکمارک بزنید و **Edit** را انتخاب کنید؛ نام را `UT Dining` بگذارید و در قسمت **URL** کد کپی‌شده بالا را جایگزین کنید.
4. **نحوه اجرا:** هر بار وارد `dining2.ut.ac.ir/Reserves` شدید، روی **نوار آدرس بالای مرورگر** بزنید، `UT Dining` را تایپ کنید و روی پیشنهاد دارای ستاره (**★**) ضربه بزنید *(Enter نزنید)*.

<details>
<summary>سایر روش‌های نصب روی اندروید (Userscript برای Firefox یا فایل ZIP)</summary>

- **Firefox + Violentmonkey / Tampermonkey:** فایل [`dist/ut-dining-unified.user.js`](https://github.com/OmidZJ/Ut_Dining/raw/main/dist/ut-dining-unified.user.js) را نصب کنید تا بدون نیاز به زدن بوکمارک، خودکار اجرا شود.
- **مرورگرهای پشتیبان اکستنشن (Kiwi / Edge Canary / Lemur):** فایل `dist/ut-dining-extension.zip` را پس از ساخت یا دانلود در بخش Extensions نصب کنید.

</details>

---

## توسعه و تست
```bash
node scripts/build-android.js   # بازسازی فایل‌های dist/ (Userscript، Bookmarklet و ZIP)
node --test tests/*.test.js     # اجرای تست‌های واحد
```
