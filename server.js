const express = require('express');
const { Pool } = require('pg');
const multer = require('multer');
const path = require('path');
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const fs = require('fs');
const rateLimit = require('express-rate-limit');
const helmet = require('helmet');
const cors = require('cors');
const nodemailer = require('nodemailer');
const { body, validationResult } = require('express-validator');

const app = express();
const port = process.env.PORT || 3000;

app.set('trust proxy', 1);

const ADMIN_EMAIL = String(process.env.ADMIN_EMAIL || 'contact.hamed.khalili@gmail.com').trim().toLowerCase();
const ADMIN_SECRET = process.env.ADMIN_SECRET || 'mehrnama-admin-secret-key-2026';

function createAdminToken(user) {
    const payload = JSON.stringify({
        id: user.id,
        email: String(user.email || '').trim().toLowerCase(),
        exp: Date.now() + 7 * 24 * 60 * 60 * 1000
    });
    const encoded = Buffer.from(payload).toString('base64url');
    const sig = crypto.createHmac('sha256', ADMIN_SECRET).update(encoded).digest('base64url');
    return `${encoded}.${sig}`;
}

function verifyAdminToken(token) {
    if (!token || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [encoded, sig] = parts;
    const expectedSig = crypto.createHmac('sha256', ADMIN_SECRET).update(encoded).digest('base64url');
    if (sig !== expectedSig) return null;
    try {
        const data = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
        if (!data || Date.now() > Number(data.exp)) return null;
        if (String(data.email || '').trim().toLowerCase() !== ADMIN_EMAIL) return null;
        return data;
    } catch (e) {
        return null;
    }
}

function requireAdmin(req, res, next) {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const adminData = verifyAdminToken(token);
    if (!adminData) {
        return res.status(403).json({
            success: false,
            error: 'دسترسی غیرمجاز؛ توکن ادمین معتبر نیست یا منقضی شده است. لطفاً یک بار خروج و دوباره با حساب ادمین وارد شوید.'
        });
    }
    req.adminUser = adminData;
    next();
}

const corsOptions = {
    origin: ['https://mehrnama.info', 'https://einherzwiekristall.de', 'http://localhost:3000'],
    methods: ['GET', 'POST', 'PUT', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization']
};
app.use(cors(corsOptions));

app.use(helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false
}));

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 150,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, error: 'تعداد درخواست‌های شما بیش از حد مجاز است. لطفاً کمی صبر کنید.' }
});

const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, error: 'تلاش‌های ناموفق بیش از حد مجاز. لطفاً ۱۵ دقیقه دیگر تلاش کنید.' }
});

app.use('/api/', apiLimiter);
app.use('/api/login', authLimiter);
app.use('/api/register', authLimiter);
app.use('/api/send-verification-code', authLimiter);
app.use('/api/forgot-password', authLimiter);

const gmailUser = process.env.GMAIL_USER || 'mehrnama.info@gmail.com';
const gmailAppPassword = process.env.GMAIL_APP_PASSWORD || '';

const mailTransporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
        user: gmailUser,
        pass: gmailAppPassword
    }
});

const verificationCodes = new Map();
const resetPasswordCodes = new Map();

function normalizeEmail(email) {
    return String(email || '').trim().toLowerCase();
}

const uploadsDir = process.env.UPLOADS_DIR
    ? path.resolve(process.env.UPLOADS_DIR)
    : path.join(__dirname, 'public', 'uploads');

if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
}

function deleteUploadFileIfExists(filePath) {
    if (!filePath || typeof filePath !== 'string') return;
    const baseName = path.basename(filePath);
    if (!baseName) return;
    const fullPath = path.join(uploadsDir, baseName);
    if (fullPath.startsWith(uploadsDir) && fs.existsSync(fullPath)) {
        try {
            fs.unlinkSync(fullPath);
        } catch (err) {
            console.warn('Could not delete upload file:', fullPath, err.message);
        }
    }
}

const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, uploadsDir),
    filename: (req, file, cb) => {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        cb(null, uniqueSuffix + path.extname(file.originalname).toLowerCase());
    }
});

const allowedVideoMimes = ['video/mp4', 'video/mkv', 'video/x-matroska', 'video/quicktime', 'video/webm', 'video/ogg'];
const allowedVideoExts = ['.mp4', '.mkv', '.mov', '.webm', '.ogg'];

const fileFilter = (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (allowedVideoMimes.includes(file.mimetype) || allowedVideoExts.includes(ext)) {
        cb(null, true);
    } else {
        cb(new Error('فرمت فایل نامعتبر است. فقط فایل‌های ویدیویی پذیرفته می‌شوند.'), false);
    }
};

const upload = multer({
    storage: storage,
    limits: { fileSize: 200 * 1024 * 1024 },
    fileFilter: fileFilter
});

const dbConnectionString = process.env.DATABASE2_URL || process.env.DATABASE_URL || 'postgresql://postgres:sdU4FbObdDnTdQ2Cdf9w@database2-gir-service:5432/databaseeqd_db';

const poolEinHerz = new Pool({
    connectionString: dbConnectionString,
    ssl: false
});

function getPool(req) {
    return poolEinHerz;
}

async function initDBForPool(pool, isGerman = false) {
    try {
        await pool.query(`
            CREATE TABLE IF NOT EXISTS users (
                id SERIAL PRIMARY KEY,
                name VARCHAR(255) NOT NULL,
                first_name VARCHAR(150),
                last_name VARCHAR(150),
                national_id VARCHAR(50),
                phone VARCHAR(50),
                manager_first_name VARCHAR(150),
                manager_last_name VARCHAR(150),
                manager_national_id VARCHAR(50),
                manager_phone VARCHAR(50),
                user_type VARCHAR(50) NOT NULL,
                phone_or_id VARCHAR(255) UNIQUE NOT NULL,
                email VARCHAR(255) UNIQUE,
                password VARCHAR(255) NOT NULL,
                province VARCHAR(100),
                city VARCHAR(100),
                district VARCHAR(100),
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS first_name VARCHAR(150);`);
        await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS last_name VARCHAR(150);`);
        await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS national_id VARCHAR(50);`);
        await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS phone VARCHAR(50);`);
        await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS manager_first_name VARCHAR(150);`);
        await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS manager_last_name VARCHAR(150);`);
        await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS manager_national_id VARCHAR(50);`);
        await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS manager_phone VARCHAR(50);`);
        await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS email VARCHAR(255);`);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS regular_users (
                id SERIAL PRIMARY KEY,
                name VARCHAR(255) NOT NULL,
                phone VARCHAR(50) UNIQUE NOT NULL,
                password VARCHAR(255) NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS charities (
                id SERIAL PRIMARY KEY,
                name VARCHAR(255) NOT NULL,
                code VARCHAR(100) UNIQUE NOT NULL,
                password VARCHAR(255) NOT NULL,
                province VARCHAR(100),
                city VARCHAR(100),
                district VARCHAR(100),
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS charity_users (
                id SERIAL PRIMARY KEY,
                charity_id INT NOT NULL,
                name VARCHAR(255) NOT NULL,
                national_id VARCHAR(50) UNIQUE NOT NULL,
                password VARCHAR(255) NOT NULL,
                province VARCHAR(100),
                city VARCHAR(100),
                district VARCHAR(100),
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS projects (
                id SERIAL PRIMARY KEY,
                title VARCHAR(255) NOT NULL,
                charity_name VARCHAR(255) NOT NULL,
                charity_id INT,
                uploader_type VARCHAR(50) DEFAULT 'legal',
                province VARCHAR(100),
                district VARCHAR(100),
                description TEXT,
                file_path VARCHAR(255),
                views INT DEFAULT 0,
                likes INT DEFAULT 0,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        await pool.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS uploader_type VARCHAR(50) DEFAULT 'legal';`);
        await pool.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS views INT DEFAULT 0;`);
        await pool.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS likes INT DEFAULT 0;`);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS charity_projects (
                id SERIAL PRIMARY KEY,
                charity_id INT NOT NULL,
                title VARCHAR(255) NOT NULL,
                province VARCHAR(100),
                district VARCHAR(100),
                description TEXT,
                file_path VARCHAR(255),
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS project_likes (
                id SERIAL PRIMARY KEY,
                user_id INT NOT NULL,
                project_id INT NOT NULL,
                UNIQUE(user_id, project_id)
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS comments (
                id SERIAL PRIMARY KEY,
                video_id INT NOT NULL,
                user_name VARCHAR(255) NOT NULL,
                text TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS project_comments (
                id SERIAL PRIMARY KEY,
                project_id INT NOT NULL,
                user_name VARCHAR(255) NOT NULL,
                text TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS subscriptions (
                id SERIAL PRIMARY KEY,
                user_id INT NOT NULL,
                charity_id INT NOT NULL,
                charity_name VARCHAR(255) NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(user_id, charity_id)
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS reports (
                id SERIAL PRIMARY KEY,
                target_type VARCHAR(20) NOT NULL,
                target_id INT NOT NULL,
                reason VARCHAR(150) NOT NULL,
                description TEXT,
                reporter_id INT,
                reporter_name VARCHAR(255),
                status VARCHAR(30) DEFAULT 'pending',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);
    } catch (err) {
        console.error('Error initializing DB:', err);
    }
}

initDBForPool(poolEinHerz, true);

app.get('/', (req, res) => {
    const hostname = req.hostname || req.headers.host || '';
    if (hostname.includes('einherzwiekristall')) {
        res.sendFile(path.join(__dirname, 'public', 'index-de.html'));
    } else {
        res.sendFile(path.join(__dirname, 'public', 'index.html'));
    }
});

app.use('/uploads', express.static(uploadsDir, {
    acceptRanges: true,
    setHeaders: (res, filePath) => {
        if (filePath.endsWith('.mp4')) {
            res.setHeader('Content-Type', 'video/mp4');
        } else if (filePath.endsWith('.mov')) {
            res.setHeader('Content-Type', 'video/quicktime');
        }
    }
}));

app.use(express.static(path.join(__dirname, 'public')));

app.post('/api/send-verification-code', [
    body('email').isEmail().withMessage('لطفاً یک آدرس ایمیل معتبر وارد کنید.')
], async (req, res, next) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        return res.status(400).json({ success: false, error: errors.array()[0].msg });
    }

    if (!gmailAppPassword) {
        return res.status(500).json({
            success: false,
            error: 'رمز برنامه‌ای GMAIL_APP_PASSWORD روی سرور تنظیم نشده است.'
        });
    }

    try {
        const email = normalizeEmail(req.body.email);
        const code = String(Math.floor(100000 + Math.random() * 900000));
        const expiresAt = Date.now() + 10 * 60 * 1000;

        verificationCodes.set(email, { code, expiresAt });

        await mailTransporter.sendMail({
            from: `"مهرنما" <${gmailUser}>`,
            to: email,
            subject: 'کد تایید ثبت‌نام در مهرنما',
            text: `کد تایید ثبت‌نام شما در سامانه مهرنما: ${code}
این کد تا ۱۰ دقیقه معتبر است.`,
            html: `
                <div dir="rtl" style="font-family: Tahoma, sans-serif; line-height: 1.8; color: #222;">
                    <h2 style="color: #cc0000;">تایید ایمیل در مهرنما</h2>
                    <p>کاربر گرامی، کد تایید ثبت‌نام شما در سامانه مهرنما عبارت است از:</p>
                    <div style="font-size: 24px; font-weight: bold; letter-spacing: 4px; background: #f3f4f6; padding: 12px 20px; border-radius: 8px; display: inline-block; margin: 10px 0;">
                        ${code}
                    </div>
                    <p style="font-size: 13px; color: #666;">این کد به مدت ۱۰ دقیقه معتبر است.</p>
                </div>
            `
        });

        res.json({ success: true, message: 'کد تایید به ایمیل شما ارسال شد.' });
    } catch (err) {
        next(err);
    }
});

app.post('/api/forgot-password/send-code', [
    body('email').isEmail().withMessage('لطفاً یک آدرس ایمیل معتبر وارد کنید.')
], async (req, res, next) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        return res.status(400).json({ success: false, error: errors.array()[0].msg });
    }

    if (!gmailAppPassword) {
        return res.status(500).json({
            success: false,
            error: 'رمز برنامه‌ای GMAIL_APP_PASSWORD روی سرور تنظیم نشده است.'
        });
    }

    try {
        const email = normalizeEmail(req.body.email);
        const pool = getPool(req);
        const userCheck = await pool.query(
            'SELECT id FROM users WHERE LOWER(email) = $1 LIMIT 1',
            [email]
        );

        if (userCheck.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'حساب کاربری با این ایمیل یافت نشد.'
            });
        }

        const code = String(Math.floor(100000 + Math.random() * 900000));
        const expiresAt = Date.now() + 10 * 60 * 1000;

        resetPasswordCodes.set(email, { code, expiresAt });

        await mailTransporter.sendMail({
            from: `"مهرنما" <${gmailUser}>`,
            to: email,
            subject: 'کد بازیابی رمز عبور در مهرنما',
            text: `کد بازیابی رمز عبور شما در سامانه مهرنما: ${code}
این کد تا ۱۰ دقیقه معتبر است.`,
            html: `
                <div dir="rtl" style="font-family: Tahoma, sans-serif; line-height: 1.8; color: #222;">
                    <h2 style="color: #cc0000;">بازیابی رمز عبور در مهرنما</h2>
                    <p>کاربر گرامی، کد بازیابی رمز عبور حساب شما در مهرنما عبارت است از:</p>
                    <div style="font-size: 24px; font-weight: bold; letter-spacing: 4px; background: #f3f4f6; padding: 12px 20px; border-radius: 8px; display: inline-block; margin: 10px 0;">
                        ${code}
                    </div>
                    <p style="font-size: 13px; color: #666;">این کد به مدت ۱۰ دقیقه معتبر است. اگر شما این درخواست را نداده‌اید، این ایمیل را نادیده بگیرید.</p>
                </div>
            `
        });

        res.json({ success: true, message: 'کد بازیابی رمز عبور به ایمیل شما ارسال شد.' });
    } catch (err) {
        next(err);
    }
});

app.post('/api/forgot-password/reset', [
    body('email').isEmail().withMessage('ایمیل معتبر الزامی است.'),
    body('code').trim().notEmpty().withMessage('کد بازیابی الزامی است.'),
    body('new_password').isLength({ min: 6 }).withMessage('رمز عبور جدید باید حداقل ۶ کاراکتر باشد.')
], async (req, res, next) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        return res.status(400).json({ success: false, error: errors.array()[0].msg });
    }

    try {
        const email = normalizeEmail(req.body.email);
        const submittedCode = String(req.body.code || '').trim();
        const savedEntry = resetPasswordCodes.get(email);

        if (!savedEntry || Date.now() > savedEntry.expiresAt) {
            resetPasswordCodes.delete(email);
            return res.status(400).json({
                success: false,
                error: 'کد بازیابی منقضی شده یا ارسال نشده است. لطفاً دوباره کد درخواست کنید.'
            });
        }

        if (savedEntry.code !== submittedCode) {
            return res.status(400).json({
                success: false,
                error: 'کد بازیابی واردشده صحیح نیست.'
            });
        }

        const pool = getPool(req);
        const hashedPassword = await bcrypt.hash(req.body.new_password, 10);
        const updateResult = await pool.query(
            'UPDATE users SET password = $1 WHERE LOWER(email) = $2 RETURNING id',
            [hashedPassword, email]
        );

        if (updateResult.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'حساب کاربری با این ایمیل یافت نشد.'
            });
        }

        resetPasswordCodes.delete(email);
        res.json({ success: true, message: 'رمز عبور شما با موفقیت تغییر کرد.' });
    } catch (err) {
        next(err);
    }
});

app.post('/api/register', [
    body('email').isEmail().withMessage('ایمیل معتبر الزامی است.'),
    body('verification_code').trim().notEmpty().withMessage('کد تایید ایمیل الزامی است.'),
    body('password').isLength({ min: 6 }).withMessage('رمز عبور باید حداقل ۶ کاراکتر باشد.')
], async (req, res, next) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        return res.status(400).json({ success: false, error: errors.array()[0].msg });
    }

    try {
        const email = normalizeEmail(req.body.email);
        const submittedCode = String(req.body.verification_code || '').trim();
        const savedEntry = verificationCodes.get(email);

        if (!savedEntry || Date.now() > savedEntry.expiresAt) {
            verificationCodes.delete(email);
            return res.status(400).json({
                success: false,
                error: 'کد تایید منقضی شده یا ارسال نشده است. لطفاً دوباره کد درخواست کنید.'
            });
        }

        if (savedEntry.code !== submittedCode) {
            return res.status(400).json({
                success: false,
                error: 'کد تایید واردشده صحیح نیست.'
            });
        }

        const userType = req.body.user_type === 'legal' ? 'legal' : 'real';

        let firstName = String(req.body.first_name || '').trim();
        let lastName = String(req.body.last_name || '').trim();
        let nationalId = String(req.body.national_id || '').trim();
        let phone = String(req.body.phone || '').trim();

        let orgName = String(req.body.name || '').trim();
        let regNo = String(req.body.reg_no || req.body.phone_or_id || '').trim();
        let managerFirstName = String(req.body.manager_first_name || '').trim();
        let managerLastName = String(req.body.manager_last_name || '').trim();
        let managerNationalId = String(req.body.manager_national_id || '').trim();
        let managerPhone = String(req.body.manager_phone || '').trim();

        let displayName = '';
        let uniqueIdentifier = '';

        const persianNameRegex = /^[؀-ۿ\s‌]+$/;
        const hasLatinRegex = /[A-Za-z]/;
        const normalizeDigits = (val) => String(val || '').trim()
            .replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 1776))
            .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 1632));
        const tenDigitRegex = /^\d{10}$/;

        const isValidPersianName = (val) => {
            const s = String(val || '').trim();
            return Boolean(s) && !hasLatinRegex.test(s) && persianNameRegex.test(s);
        };

        if (userType === 'real') {
            if (!firstName || !lastName || !nationalId || !phone) {
                return res.status(400).json({
                    success: false,
                    error: 'لطفاً نام، نام خانوادگی، کد ملی و شماره همراه منطبق با کد ملی را کامل وارد کنید.'
                });
            }
            if (!isValidPersianName(firstName) || !isValidPersianName(lastName)) {
                return res.status(400).json({
                    success: false,
                    error: 'نام و نام خانوادگی باید فقط به حروف فارسی نوشته شوند و حروف انگلیسی مجاز نیست.'
                });
            }
            nationalId = normalizeDigits(nationalId);
            if (!tenDigitRegex.test(nationalId)) {
                return res.status(400).json({
                    success: false,
                    error: 'کد ملی باید دقیقاً ۱۰ رقم باشد.'
                });
            }
            phone = normalizeDigits(phone);
            displayName = `${firstName} ${lastName}`.trim();
            uniqueIdentifier = email;
        } else {
            if (!orgName || !regNo || !managerFirstName || !managerLastName || !managerNationalId || !managerPhone) {
                return res.status(400).json({
                    success: false,
                    error: 'لطفاً نام موسسه، شماره ثبت و مشخصات کامل مدیر موسسه (نام، نام خانوادگی، کد ملی و شماره همراه) را وارد کنید.'
                });
            }
            if (!isValidPersianName(orgName) || !isValidPersianName(managerFirstName) || !isValidPersianName(managerLastName)) {
                return res.status(400).json({
                    success: false,
                    error: 'نام موسسه، نام مدیر و نام خانوادگی مدیر باید فقط به حروف فارسی نوشته شوند و حروف انگلیسی مجاز نیست.'
                });
            }
            managerNationalId = normalizeDigits(managerNationalId);
            if (!tenDigitRegex.test(managerNationalId)) {
                return res.status(400).json({
                    success: false,
                    error: 'کد ملی مدیر موسسه باید دقیقاً ۱۰ رقم باشد.'
                });
            }
            managerPhone = normalizeDigits(managerPhone);
            displayName = orgName;
            uniqueIdentifier = email;
        }

        const pool = getPool(req);
        const existingEmail = await pool.query('SELECT id FROM users WHERE LOWER(email) = $1 LIMIT 1', [email]);
        if (existingEmail.rows.length > 0) {
            return res.status(400).json({
                success: false,
                error: 'این ایمیل قبلاً در سامانه ثبت شده است.'
            });
        }

        const hashedPassword = await bcrypt.hash(req.body.password, 10);
        const result = await pool.query(
            `INSERT INTO users (
                name, first_name, last_name, national_id, phone,
                manager_first_name, manager_last_name, manager_national_id, manager_phone,
                user_type, phone_or_id, email, password, province, city, district
            )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
             RETURNING id, name, user_type, email`,
            [
                displayName,
                userType === 'real' ? firstName : null,
                userType === 'real' ? lastName : null,
                userType === 'real' ? nationalId : null,
                userType === 'real' ? phone : null,
                userType === 'legal' ? managerFirstName : null,
                userType === 'legal' ? managerLastName : null,
                userType === 'legal' ? managerNationalId : null,
                userType === 'legal' ? managerPhone : null,
                userType,
                uniqueIdentifier,
                email,
                hashedPassword,
                req.body.province || null,
                req.body.city || null,
                req.body.district || null
            ]
        );

        verificationCodes.delete(email);
        const newUser = result.rows[0];
        const isAdmin = normalizeEmail(newUser.email) === ADMIN_EMAIL;

        res.json({
            success: true,
            user: {
                id: newUser.id,
                name: newUser.name,
                type: newUser.user_type,
                email: newUser.email,
                is_admin: isAdmin,
                admin_token: isAdmin ? createAdminToken(newUser) : undefined
            }
        });
    } catch (err) {
        next(err);
    }
});

app.post('/api/login', [
    body('email').isEmail().withMessage('لطفاً ایمیل معتبر وارد کنید.'),
    body('password').notEmpty().withMessage('رمز عبور الزامی است.')
], async (req, res, next) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        return res.status(400).json({ success: false, error: errors.array()[0].msg });
    }

    try {
        const pool = getPool(req);
        const email = normalizeEmail(req.body.email);
        const { password } = req.body;

        const result = await pool.query('SELECT * FROM users WHERE LOWER(email) = $1 LIMIT 1', [email]);
        if (result.rows.length === 0) {
            return res.status(400).json({ success: false, error: 'کاربری با این ایمیل یافت نشد.' });
        }

        const user = result.rows[0];
        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
            return res.status(400).json({ success: false, error: 'رمز عبور اشتباه است.' });
        }

        const isAdmin = normalizeEmail(user.email) === ADMIN_EMAIL;

        res.json({
            success: true,
            user: {
                id: user.id,
                name: user.name,
                type: user.user_type,
                email: user.email,
                is_admin: isAdmin,
                admin_token: isAdmin ? createAdminToken(user) : undefined
            }
        });
    } catch (err) {
        next(err);
    }
});

// ==================== ADMIN API ROUTES ====================

app.get('/api/admin/overview', requireAdmin, async (req, res, next) => {
    try {
        const pool = getPool(req);

        const [usersRes, projectsRes, commentsRes, subsRes, reportsRes] = await Promise.all([
            pool.query(`
                SELECT id, name, first_name, last_name, national_id, phone,
                       manager_first_name, manager_last_name, manager_national_id, manager_phone,
                       user_type, email, province, city, district, created_at
                FROM users
                ORDER BY id DESC
            `),
            pool.query(`
                SELECT id, title, charity_name, charity_id, uploader_type,
                       province, district, description, file_path, views, likes, created_at
                FROM projects
                ORDER BY id DESC
            `),
            pool.query(`
                SELECT c.id, c.video_id, c.user_name, c.text, c.created_at, p.title AS video_title
                FROM comments c
                LEFT JOIN projects p ON c.video_id = p.id
                ORDER BY c.id DESC
                LIMIT 200
            `),
            pool.query(`SELECT COUNT(*)::int AS count FROM subscriptions`),
            pool.query(`
                SELECT r.id, r.target_type, r.target_id, r.reason, r.description,
                       r.reporter_id, r.reporter_name, r.status, r.created_at,
                       p.title AS video_title,
                       u.name AS user_name
                FROM reports r
                LEFT JOIN projects p ON r.target_type = 'video' AND r.target_id = p.id
                LEFT JOIN users u ON r.target_type = 'user' AND r.target_id = u.id
                ORDER BY r.id DESC
                LIMIT 200
            `)
        ]);

        const users = usersRes.rows;
        const projects = projectsRes.rows;
        const comments = commentsRes.rows;
        const reports = reportsRes.rows;

        const stats = {
            total_users: users.length,
            real_users: users.filter(u => u.user_type === 'real').length,
            legal_users: users.filter(u => u.user_type === 'legal').length,
            total_projects: projects.length,
            total_views: projects.reduce((sum, p) => sum + (Number(p.views) || 0), 0),
            total_likes: projects.reduce((sum, p) => sum + (Number(p.likes) || 0), 0),
            total_comments: comments.length,
            total_subscriptions: subsRes.rows[0]?.count || 0,
            total_reports: reports.length,
            pending_reports: reports.filter(r => r.status === 'pending').length
        };

        res.json({
            success: true,
            stats,
            users,
            projects,
            comments,
            reports
        });
    } catch (err) {
        next(err);
    }
});

app.delete('/api/admin/users/:id', requireAdmin, async (req, res, next) => {
    try {
        const pool = getPool(req);
        const targetUserId = Number(req.params.id);

        if (!targetUserId) {
            return res.status(400).json({ success: false, error: 'شناسه کاربر معتبر نیست.' });
        }

        const userRes = await pool.query('SELECT id, email FROM users WHERE id = $1', [targetUserId]);
        if (userRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'کاربر یافت نشد.' });
        }

        if (normalizeEmail(userRes.rows[0].email) === ADMIN_EMAIL) {
            return res.status(400).json({ success: false, error: 'حساب ادمین اصلی قابل حذف نیست.' });
        }

        await pool.query('DELETE FROM subscriptions WHERE user_id = $1 OR charity_id = $1', [targetUserId]);
        await pool.query('DELETE FROM project_likes WHERE user_id = $1', [targetUserId]);
        await pool.query('DELETE FROM users WHERE id = $1', [targetUserId]);

        res.json({ success: true, message: 'کاربر با موفقیت حذف شد.' });
    } catch (err) {
        next(err);
    }
});

app.delete('/api/admin/comments/:id', requireAdmin, async (req, res, next) => {
    try {
        const pool = getPool(req);
        const commentId = Number(req.params.id);
        if (!commentId) {
            return res.status(400).json({ success: false, error: 'شناسه نظر معتبر نیست.' });
        }
        await pool.query('DELETE FROM comments WHERE id = $1', [commentId]);
        res.json({ success: true, message: 'نظر با موفقیت حذف شد.' });
    } catch (err) {
        next(err);
    }
});

// ==================== REPORTS API ROUTES ====================

app.post('/api/reports', [
    body('target_type').isIn(['video', 'user']).withMessage('نوع گزارش باید ویدیو یا کاربر باشد.'),
    body('target_id').isInt({ min: 1 }).withMessage('شناسه مورد گزارش معتبر نیست.'),
    body('reason').trim().notEmpty().withMessage('انتخاب دلیل گزارش الزامی است.')
], async (req, res, next) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        return res.status(400).json({ success: false, error: errors.array()[0].msg });
    }

    try {
        const pool = getPool(req);
        const targetType = req.body.target_type;
        const targetId = Number(req.body.target_id);
        const reason = String(req.body.reason || '').trim().slice(0, 150);
        const description = String(req.body.description || '').trim().slice(0, 1000);
        const reporterId = req.body.reporter_id ? Number(req.body.reporter_id) : null;
        const reporterName = String(req.body.reporter_name || 'کاربر مهمان').trim().slice(0, 255);

        if (reporterId) {
            const dupCheck = await pool.query(
                `SELECT id FROM reports
                 WHERE target_type = $1 AND target_id = $2 AND reporter_id = $3 AND status = 'pending'
                 LIMIT 1`,
                [targetType, targetId, reporterId]
            );
            if (dupCheck.rows.length > 0) {
                return res.status(400).json({
                    success: false,
                    error: 'شما قبلاً یک گزارش در حال بررسی برای این مورد ثبت کرده‌اید.'
                });
            }
        }

        const insertRes = await pool.query(
            `INSERT INTO reports (target_type, target_id, reason, description, reporter_id, reporter_name, status)
             VALUES ($1, $2, $3, $4, $5, $6, 'pending')
             RETURNING *`,
            [targetType, targetId, reason, description || null, reporterId, reporterName]
        );

        res.json({
            success: true,
            message: 'گزارش شما با موفقیت ثبت شد و در داشبورد مدیریت بررسی خواهد شد.',
            report: insertRes.rows[0]
        });
    } catch (err) {
        next(err);
    }
});

app.get('/api/admin/reports', requireAdmin, async (req, res, next) => {
    try {
        const pool = getPool(req);
        const result = await pool.query(`
            SELECT r.id, r.target_type, r.target_id, r.reason, r.description,
                   r.reporter_id, r.reporter_name, r.status, r.created_at,
                   p.title AS video_title,
                   u.name AS user_name
            FROM reports r
            LEFT JOIN projects p ON r.target_type = 'video' AND r.target_id = p.id
            LEFT JOIN users u ON r.target_type = 'user' AND r.target_id = u.id
            ORDER BY r.id DESC
            LIMIT 200
        `);
        res.json({ success: true, reports: result.rows });
    } catch (err) {
        next(err);
    }
});

app.patch('/api/admin/reports/:id', requireAdmin, async (req, res, next) => {
    try {
        const pool = getPool(req);
        const reportId = Number(req.params.id);
        const status = String(req.body.status || '').trim();
        if (!reportId || !['pending', 'reviewed', 'dismissed'].includes(status)) {
            return res.status(400).json({ success: false, error: 'وضعیت یا شناسه گزارش معتبر نیست.' });
        }
        const upd = await pool.query(
            'UPDATE reports SET status = $1 WHERE id = $2 RETURNING *',
            [status, reportId]
        );
        if (upd.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'گزارش یافت نشد.' });
        }
        res.json({ success: true, report: upd.rows[0] });
    } catch (err) {
        next(err);
    }
});

app.delete('/api/admin/reports/:id', requireAdmin, async (req, res, next) => {
    try {
        const pool = getPool(req);
        const reportId = Number(req.params.id);
        if (!reportId) {
            return res.status(400).json({ success: false, error: 'شناسه گزارش معتبر نیست.' });
        }
        await pool.query('DELETE FROM reports WHERE id = $1', [reportId]);
        res.json({ success: true, message: 'گزارش حذف شد.' });
    } catch (err) {
        next(err);
    }
});

// ==================== PROJECTS & PUBLIC ROUTES ====================

app.get('/api/projects', async (req, res, next) => {
    try {
        const pool = getPool(req);
        const result = await pool.query(`
            SELECT * FROM projects
            ORDER BY COALESCE(likes, 0) DESC, id DESC
        `);
        res.json(result.rows);
    } catch (err) {
        next(err);
    }
});

app.post('/api/projects', upload.single('media_file'), async (req, res, next) => {
    try {
        const pool = getPool(req);
        const title = String(req.body.title || '').trim();
        const charityName = String(req.body.charity_name || '').trim();
        const charityId = req.body.charity_id ? Number(req.body.charity_id) : null;
        const uploaderType = req.body.user_type === 'real' ? 'real' : 'legal';
        const province = String(req.body.province || '').trim();
        const district = String(req.body.district || 'مرکزی').trim();
        const description = String(req.body.description || '').trim();

        if (!title || !province || !charityId) {
            return res.status(400).json({
                success: false,
                error: 'لطفاً وارد حساب کاربری شوید و عنوان و استان را تکمیل کنید.'
            });
        }

        if (!req.file) {
            return res.status(400).json({
                success: false,
                error: 'لطفاً یک فایل ویدیویی انتخاب کنید.'
            });
        }

        const filePath = '/uploads/' + req.file.filename;

        const result = await pool.query(
            `INSERT INTO projects (title, charity_name, charity_id, uploader_type, province, district, description, file_path, views, likes)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, 0) RETURNING *`,
            [
                title,
                charityName || (uploaderType === 'real' ? 'کاربر حقیقی' : 'کاربر حقوقی'),
                charityId,
                uploaderType,
                province,
                district || 'مرکزی',
                description,
                filePath
            ]
        );
        res.json({ success: true, project: result.rows[0] });
    } catch (err) {
        next(err);
    }
});

app.put('/api/projects/:id', upload.single('media_file'), async (req, res, next) => {
    try {
        const pool = getPool(req);
        const { id } = req.params;
        const { title, province, district, description } = req.body;

        let oldFilePath = null;
        if (req.file) {
            const existing = await pool.query('SELECT file_path FROM projects WHERE id = $1', [id]);
            if (existing.rows.length > 0) {
                oldFilePath = existing.rows[0].file_path;
            }
        }

        let query = `UPDATE projects SET title = $1, province = $2, district = $3, description = $4`;
        let params = [title, province, district, description];

        if (req.file) {
            const filePath = '/uploads/' + req.file.filename;
            query += `, file_path = $5 WHERE id = $6 RETURNING *`;
            params.push(filePath, id);
        } else {
            query += ` WHERE id = $5 RETURNING *`;
            params.push(id);
        }

        const result = await pool.query(query, params);
        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'پروژه یافت نشد.' });
        }

        if (req.file && oldFilePath) {
            deleteUploadFileIfExists(oldFilePath);
        }

        res.json({ success: true, project: result.rows[0] });
    } catch (err) {
        next(err);
    }
});

app.delete('/api/projects/:id', async (req, res, next) => {
    try {
        const pool = getPool(req);
        const projectId = Number(req.params.id);
        const requesterId = req.body && req.body.charity_id ? Number(req.body.charity_id) : Number(req.query.charity_id);
        const authHeader = req.headers.authorization || '';
        const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
        const isAdmin = Boolean(verifyAdminToken(token));

        if (!projectId) {
            return res.status(400).json({ success: false, error: 'شناسه ویدیو معتبر نیست.' });
        }

        const existingResult = await pool.query('SELECT * FROM projects WHERE id = $1', [projectId]);
        if (existingResult.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'ویدیو یافت نشد.' });
        }

        const project = existingResult.rows[0];
        if (!isAdmin && (!requesterId || Number(project.charity_id) !== requesterId)) {
            return res.status(403).json({ success: false, error: 'شما اجازه حذف این ویدیو را ندارید.' });
        }

        await pool.query('DELETE FROM project_likes WHERE project_id = $1', [projectId]);
        await pool.query('DELETE FROM comments WHERE video_id = $1', [projectId]);
        await pool.query('DELETE FROM projects WHERE id = $1', [projectId]);

        deleteUploadFileIfExists(project.file_path);

        res.json({ success: true, message: 'ویدیو با موفقیت حذف شد.' });
    } catch (err) {
        next(err);
    }
});

app.post('/api/projects/:id/view', async (req, res, next) => {
    try {
        const pool = getPool(req);
        const projectId = req.params.id;
        const result = await pool.query(
            'UPDATE projects SET views = COALESCE(views, 0) + 1 WHERE id = $1 RETURNING views',
            [projectId]
        );
        if (result.rows.length > 0) {
            res.json({ success: true, views: result.rows[0].views });
        } else {
            res.status(404).json({ success: false, error: 'Not found' });
        }
    } catch (err) {
        next(err);
    }
});

app.post('/api/projects/:id/like', async (req, res, next) => {
    try {
        const pool = getPool(req);
        const projectId = req.params.id;
        const { user_id } = req.body;

        if (!user_id) {
            return res.status(400).json({ success: false, error: 'شناسه کاربر معتبر نیست.' });
        }

        const check = await pool.query(
            'SELECT * FROM project_likes WHERE user_id = $1 AND project_id = $2',
            [user_id, projectId]
        );

        let liked = false;
        let updateResult;

        if (check.rows.length > 0) {
            await pool.query('DELETE FROM project_likes WHERE user_id = $1 AND project_id = $2', [user_id, projectId]);
            updateResult = await pool.query(
                'UPDATE projects SET likes = GREATEST(COALESCE(likes, 0) - 1, 0) WHERE id = $1 RETURNING likes',
                [projectId]
            );
            liked = false;
        } else {
            await pool.query('INSERT INTO project_likes (user_id, project_id) VALUES ($1, $2)', [user_id, projectId]);
            updateResult = await pool.query(
                'UPDATE projects SET likes = COALESCE(likes, 0) + 1 WHERE id = $1 RETURNING likes',
                [projectId]
            );
            liked = true;
        }

        res.json({
            success: true,
            liked: liked,
            likes: updateResult.rows[0].likes
        });
    } catch (err) {
        next(err);
    }
});

app.get('/api/projects/:id/user-liked', async (req, res, next) => {
    try {
        const pool = getPool(req);
        const projectId = req.params.id;
        const userId = req.query.user_id;
        if (!userId) return res.json({ liked: false });

        const check = await pool.query(
            'SELECT * FROM project_likes WHERE user_id = $1 AND project_id = $2',
            [userId, projectId]
        );
        res.json({ liked: check.rows.length > 0 });
    } catch (err) {
        next(err);
    }
});

app.get('/api/comments/:video_id', async (req, res, next) => {
    try {
        const pool = getPool(req);
        const { video_id } = req.params;
        const result = await pool.query('SELECT user_name as user, text FROM comments WHERE video_id = $1 ORDER BY id DESC', [video_id]);
        res.json(result.rows);
    } catch (err) {
        next(err);
    }
});

app.post('/api/comments', async (req, res, next) => {
    try {
        const pool = getPool(req);
        const { video_id, user_name, text } = req.body;
        await pool.query('INSERT INTO comments (video_id, user_name, text) VALUES ($1, $2, $3)', [video_id, user_name, text]);
        res.json({ success: true });
    } catch (err) {
        next(err);
    }
});

app.get('/api/subscriptions/:user_id', async (req, res, next) => {
    try {
        const pool = getPool(req);
        const { user_id } = req.params;
        const result = await pool.query('SELECT charity_id as id, charity_name as name FROM subscriptions WHERE user_id = $1', [user_id]);
        res.json(result.rows);
    } catch (err) {
        next(err);
    }
});

app.post('/api/subscriptions/toggle', async (req, res, next) => {
    try {
        const pool = getPool(req);
        const { user_id, charity_id, charity_name } = req.body;
        const check = await pool.query('SELECT * FROM subscriptions WHERE user_id = $1 AND charity_id = $2', [user_id, charity_id]);
        if (check.rows.length > 0) {
            await pool.query('DELETE FROM subscriptions WHERE user_id = $1 AND charity_id = $2', [user_id, charity_id]);
            res.json({ success: true, subscribed: false });
        } else {
            await pool.query('INSERT INTO subscriptions (user_id, charity_id, charity_name) VALUES ($1, $2, $3)', [user_id, charity_id, charity_name]);
            res.json({ success: true, subscribed: true });
        }
    } catch (err) {
        next(err);
    }
});

app.use((err, req, res, next) => {
    console.error('Server Error Detail:', err.message);
    res.status(500).json({
        success: false,
        error: err.message || 'خطای داخلی سرور'
    });
});

app.listen(port, () => {
    console.log(`Server running on port ${port}`);
});
