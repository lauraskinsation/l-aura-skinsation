const path = require("path");
const fs = require("fs");

// Load .env from backend directory or parent directory
require("dotenv").config({ path: path.join(__dirname, ".env") });
require("dotenv").config({ path: path.join(__dirname, "../.env") });

const express = require("express");
const cors = require("cors");
const multer = require("multer");
const { createClient } = require("@supabase/supabase-js");

const app = express();
const PORT = process.env.PORT || 3000;

/* =====================================================
   MIDDLEWARE
===================================================== */

app.use(cors({
    origin: "*",
    methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"]
}));

app.use(express.json({ limit: "15mb" }));
app.use(express.urlencoded({ extended: true, limit: "15mb" }));

/* =====================================================
   SUPABASE CLIENT SETUP
===================================================== */

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;

if (!SUPABASE_URL || !SUPABASE_KEY) {
    console.warn("WARNING: Supabase URL or Service Key is missing in environment variables.");
}

const supabase = (SUPABASE_URL && SUPABASE_KEY)
    ? createClient(SUPABASE_URL, SUPABASE_KEY)
    : null;

/* =====================================================
   UPLOADS / MULTER CONFIGURATION
===================================================== */

const uploadsFolder = path.join(__dirname, "uploads");
if (!fs.existsSync(uploadsFolder)) {
    fs.mkdirSync(uploadsFolder, { recursive: true });
}

app.use("/uploads", express.static(uploadsFolder));

const storage = multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadsFolder),
    filename: (_req, file, cb) => {
        const ext = path.extname(file.originalname) || ".jpg";
        cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`);
    }
});

const upload = multer({
    storage: storage,
    limits: { fileSize: 10 * 1024 * 1024 }, // 10MB
    fileFilter: (_req, file, cb) => {
        if (file.mimetype && file.mimetype.startsWith("image/")) {
            cb(null, true);
        } else {
            cb(new Error("Only image files are allowed."));
        }
    }
});

/* =====================================================
   SUPABASE STORAGE IMAGE HELPER
===================================================== */

async function uploadImageToSupabase(file, folder = "products") {
    if (!file) return "";

    if (!supabase) {
        return `/uploads/${file.filename}`;
    }

    try {
        const ext = path.extname(file.originalname) || ".jpg";
        const uniqueFilename = `${folder}/${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`;
        const fileBuffer = fs.readFileSync(file.path);

        const { error } = await supabase.storage
            .from("product-images")
            .upload(uniqueFilename, fileBuffer, {
                contentType: file.mimetype,
                upsert: false
            });

        if (error) {
            console.error("Supabase Storage upload error:", error);
            return `/uploads/${file.filename}`;
        }

        const { data } = supabase.storage
            .from("product-images")
            .getPublicUrl(uniqueFilename);

        // Delete temporary local file
        if (fs.existsSync(file.path)) {
            try { fs.unlinkSync(file.path); } catch (_) {}
        }

        return data.publicUrl;
    } catch (err) {
        console.error("Storage upload exception:", err.message);
        return `/uploads/${file.filename}`;
    }
}

/* =====================================================
   HEALTH CHECK
===================================================== */

app.get("/", (_req, res) => {
    res.json({
        success: true,
        message: "L’Aura Skinsation backend is running.",
        database: supabase ? "Supabase PostgreSQL (Connected)" : "Disconnected",
        timestamp: new Date().toISOString()
    });
});

app.get("/api/health", async (_req, res) => {
    let dbStatus = "not_configured";
    if (supabase) {
        try {
            const { error } = await supabase.from("products").select("id").limit(1);
            dbStatus = error ? `error: ${error.message}` : "connected";
        } catch (e) {
            dbStatus = `exception: ${e.message}`;
        }
    }
    res.json({
        success: true,
        status: "ok",
        database: dbStatus,
        service: "L’Aura Skinsation API",
        timestamp: new Date().toISOString()
    });
});

/* =====================================================
   PRODUCTS API
===================================================== */

// GET ALL PRODUCTS
app.get("/api/products", async (_req, res) => {
    try {
        if (!supabase) {
            return res.status(500).json({ success: false, message: "Database not configured." });
        }
        const { data: products, error } = await supabase
            .from("products")
            .select("*")
            .order("id", { ascending: false });

        if (error) throw error;

        res.json({ success: true, products: products || [] });
    } catch (error) {
        console.error("GET PRODUCTS ERROR:", error);
        res.status(500).json({ success: false, message: "Could not load products." });
    }
});

// GET SINGLE PRODUCT
app.get("/api/products/:id", async (req, res) => {
    try {
        const id = Number(req.params.id);
        const { data: product, error } = await supabase
            .from("products")
            .select("*")
            .eq("id", id)
            .single();

        if (error || !product) {
            return res.status(404).json({ success: false, message: "Product not found." });
        }

        res.json({ success: true, product });
    } catch (error) {
        console.error("GET PRODUCT ERROR:", error);
        res.status(500).json({ success: false, message: "Could not load product." });
    }
});

// ADD NEW PRODUCT
app.post("/api/products", upload.single("image"), async (req, res) => {
    try {
        const { name, price, description, skinType, skin_type, concern, stock } = req.body || {};
        const finalSkinType = skinType || skin_type;

        if (!name || price === undefined || !description || !finalSkinType || !concern) {
            return res.status(400).json({
                success: false,
                message: "Please provide all required product information."
            });
        }

        const numericPrice = Number(price);
        const numericStock = Number(stock || 0);

        if (Number.isNaN(numericPrice) || Number.isNaN(numericStock)) {
            return res.status(400).json({
                success: false,
                message: "Price and stock must be valid numbers."
            });
        }

        let imagePath = "";
        if (req.file) {
            imagePath = await uploadImageToSupabase(req.file, "products");
        }

        const { data: newProduct, error } = await supabase
            .from("products")
            .insert([{
                name: name.trim(),
                price: numericPrice,
                description: description.trim(),
                skin_type: finalSkinType.trim(),
                concern: concern.trim(),
                image: imagePath,
                stock: numericStock
            }])
            .select()
            .single();

        if (error) throw error;

        res.status(201).json({
            success: true,
            message: "Product added successfully to Supabase.",
            product: newProduct
        });
    } catch (error) {
        console.error("ADD PRODUCT ERROR:", error);
        res.status(500).json({
            success: false,
            message: error.message || "Could not add product."
        });
    }
});

// UPDATE PRODUCT
app.put("/api/products/:id", upload.single("image"), async (req, res) => {
    try {
        const id = Number(req.params.id);
        const { name, price, description, skinType, skin_type, concern, stock } = req.body || {};

        const updates = {};
        if (name) updates.name = name.trim();
        if (price !== undefined && price !== "") {
            const numericPrice = Number(price);
            if (Number.isNaN(numericPrice)) {
                return res.status(400).json({ success: false, message: "Price must be a valid number." });
            }
            updates.price = numericPrice;
        }
        if (description) updates.description = description.trim();
        if (skinType || skin_type) updates.skin_type = (skinType || skin_type).trim();
        if (concern) updates.concern = concern.trim();
        if (stock !== undefined && stock !== "") {
            const numericStock = Number(stock);
            if (Number.isNaN(numericStock)) {
                return res.status(400).json({ success: false, message: "Stock must be a valid number." });
            }
            updates.stock = numericStock;
        }

        if (req.file) {
            updates.image = await uploadImageToSupabase(req.file, "products");
        }

        const { data: updatedProduct, error } = await supabase
            .from("products")
            .update(updates)
            .eq("id", id)
            .select()
            .single();

        if (error) throw error;

        res.json({
            success: true,
            message: "Product updated successfully.",
            product: updatedProduct
        });
    } catch (error) {
        console.error("UPDATE PRODUCT ERROR:", error);
        res.status(500).json({
            success: false,
            message: error.message || "Could not update product."
        });
    }
});

// DELETE PRODUCT
app.delete("/api/products/:id", async (req, res) => {
    try {
        const id = Number(req.params.id);
        const { error } = await supabase
            .from("products")
            .delete()
            .eq("id", id);

        if (error) throw error;

        res.json({ success: true, message: "Product deleted successfully." });
    } catch (error) {
        console.error("DELETE PRODUCT ERROR:", error);
        res.status(500).json({ success: false, message: "Could not delete product." });
    }
});

/* =====================================================
   CUSTOMER REVIEWS API
===================================================== */

// GET PUBLISHED REVIEWS (STOREFRONT)
app.get("/api/reviews", async (_req, res) => {
    try {
        const { data: reviews, error } = await supabase
            .from("reviews")
            .select("*")
            .eq("published", 1)
            .order("id", { ascending: false });

        if (error) throw error;
        res.json({ success: true, reviews: reviews || [] });
    } catch (error) {
        console.error("GET REVIEWS ERROR:", error);
        res.status(500).json({ success: false, message: "Could not load reviews." });
    }
});

// GET ALL REVIEWS (ADMIN)
app.get("/api/admin/reviews", async (_req, res) => {
    try {
        const { data: reviews, error } = await supabase
            .from("reviews")
            .select("*")
            .order("id", { ascending: false });

        if (error) throw error;
        res.json({ success: true, reviews: reviews || [] });
    } catch (error) {
        console.error("GET ADMIN REVIEWS ERROR:", error);
        res.status(500).json({ success: false, message: "Could not load reviews." });
    }
});

// ADD REVIEW
app.post(
    "/api/reviews",
    upload.fields([
        { name: "beforeImage", maxCount: 1 },
        { name: "afterImage", maxCount: 1 }
    ]),
    async (req, res) => {
        try {
            const { customerName, customer_name, rating, review } = req.body;
            const finalCustomerName = customerName || customer_name;

            if (!finalCustomerName || !rating || !review) {
                return res.status(400).json({
                    success: false,
                    message: "Please fill in all review fields."
                });
            }

            let beforeImageUrl = "";
            let afterImageUrl = "";

            if (req.files && req.files.beforeImage && req.files.beforeImage[0]) {
                beforeImageUrl = await uploadImageToSupabase(req.files.beforeImage[0], "reviews/before");
            }
            if (req.files && req.files.afterImage && req.files.afterImage[0]) {
                afterImageUrl = await uploadImageToSupabase(req.files.afterImage[0], "reviews/after");
            }

            const { data: newReview, error } = await supabase
                .from("reviews")
                .insert([{
                    customer_name: finalCustomerName.trim(),
                    rating: Number(rating) || 5,
                    review: review.trim(),
                    before_image: beforeImageUrl,
                    after_image: afterImageUrl,
                    published: 1
                }])
                .select()
                .single();

            if (error) throw error;

            res.status(201).json({
                success: true,
                message: "Review added successfully.",
                review: newReview
            });
        } catch (error) {
            console.error("ADD REVIEW ERROR:", error);
            res.status(500).json({
                success: false,
                message: error.message || "Could not add review."
            });
        }
    }
);

// TOGGLE PUBLISH REVIEW
app.put("/api/reviews/:id/publish", async (req, res) => {
    try {
        const id = Number(req.params.id);
        let nextPublished;

        if (req.body && req.body.published !== undefined) {
            nextPublished = Number(req.body.published) ? 1 : 0;
        } else {
            const { data: current, error: fetchError } = await supabase
                .from("reviews")
                .select("published")
                .eq("id", id)
                .single();

            if (fetchError || !current) {
                return res.status(404).json({ success: false, message: "Review not found." });
            }
            nextPublished = current.published ? 0 : 1;
        }

        const { error } = await supabase
            .from("reviews")
            .update({ published: nextPublished })
            .eq("id", id);

        if (error) throw error;
        res.json({ success: true, message: "Review visibility updated.", published: nextPublished });
    } catch (error) {
        console.error("TOGGLE REVIEW ERROR:", error);
        res.status(500).json({ success: false, message: "Could not update review status." });
    }
});

// DELETE REVIEW
app.delete("/api/reviews/:id", async (req, res) => {
    try {
        const id = Number(req.params.id);
        const { error } = await supabase.from("reviews").delete().eq("id", id);
        if (error) throw error;
        res.json({ success: true, message: "Review deleted successfully." });
    } catch (error) {
        console.error("DELETE REVIEW ERROR:", error);
        res.status(500).json({ success: false, message: "Could not delete review." });
    }
});

/* =====================================================
   RECOMMENDATION REQUESTS API
===================================================== */

// GET ALL RECOMMENDATION REQUESTS
app.get("/api/recommendation-requests", async (_req, res) => {
    try {
        const { data: requests, error } = await supabase
            .from("recommendation_requests")
            .select("*")
            .order("id", { ascending: false });

        if (error) throw error;
        res.json({ success: true, requests: requests || [] });
    } catch (error) {
        console.error("GET RECOMMENDATION REQUESTS ERROR:", error);
        res.status(500).json({ success: false, message: "Could not load recommendation requests." });
    }
});

// SUBMIT NEW RECOMMENDATION REQUEST
app.post("/api/recommendation-requests", async (req, res) => {
    try {
        const {
            mainConcern, currentProduct, previousProducts, routine,
            irritation, allergies, budget, customerName,
            customerEmail, customerPhone, skinType
        } = req.body;

        if (!mainConcern || !customerName) {
            return res.status(400).json({
                success: false,
                message: "Please provide your main concern and name."
            });
        }

        const { data: request, error } = await supabase
            .from("recommendation_requests")
            .insert([{
                main_concern: mainConcern,
                skin_type: skinType || "Not specified",
                current_product: currentProduct || "",
                previous_products: previousProducts || "",
                routine: routine || "",
                irritation: irritation || "",
                allergies: allergies || "",
                budget: budget || "",
                customer_name: customerName,
                customer_email: customerEmail || "",
                customer_phone: customerPhone || "",
                status: "New"
            }])
            .select()
            .single();

        if (error) throw error;

        res.status(201).json({
            success: true,
            message: "Skin assessment submitted successfully.",
            request
        });
    } catch (error) {
        console.error("ADD RECOMMENDATION REQUEST ERROR:", error);
        res.status(500).json({ success: false, message: "Could not submit assessment." });
    }
});

// UPDATE RECOMMENDATION REQUEST STATUS
app.put("/api/recommendation-requests/:id/status", async (req, res) => {
    try {
        const id = Number(req.params.id);
        const { status } = req.body;

        const { error } = await supabase
            .from("recommendation_requests")
            .update({ status: status || "Reviewed" })
            .eq("id", id);

        if (error) throw error;
        res.json({ success: true, message: "Status updated." });
    } catch (error) {
        console.error("UPDATE STATUS ERROR:", error);
        res.status(500).json({ success: false, message: "Could not update status." });
    }
});

// SAVE RECOMMENDATION
app.put("/api/recommendation-requests/:id/recommendation", async (req, res) => {
    try {
        const id = Number(req.params.id);
        const { recommendation, recommendation_notes } = req.body;

        const { error } = await supabase
            .from("recommendation_requests")
            .update({
                recommendation: recommendation || "",
                recommendation_notes: recommendation_notes || "",
                status: "Recommended"
            })
            .eq("id", id);

        if (error) throw error;
        res.json({ success: true, message: "Recommendation saved successfully." });
    } catch (error) {
        console.error("SAVE RECOMMENDATION ERROR:", error);
        res.status(500).json({ success: false, message: "Could not save recommendation." });
    }
});

/* =====================================================
   CONTACT & BUSINESS SETTINGS API
===================================================== */

// GET CONTACT SETTINGS
app.get("/api/contact", async (_req, res) => {
    try {
        const { data, error } = await supabase
            .from("contact_settings")
            .select("*")
            .limit(1);

        if (error) throw error;

        const contact = (data && data.length > 0) ? data[0] : {};
        res.json({ success: true, contact });
    } catch (error) {
        console.error("GET CONTACT ERROR:", error);
        res.status(500).json({ success: false, message: "Could not load contact details." });
    }
});

// UPDATE CONTACT SETTINGS
app.put("/api/contact", async (req, res) => {
    try {
        const {
            whatsapp, phone, email, instagram, tiktok, address,
            delivery_areas, delivery_fee, bank_name, account_name,
            account_number, payment_methods, recommendation_fee
        } = req.body;

        const updates = {
            whatsapp: whatsapp || "",
            phone: phone || "",
            email: email || "",
            instagram: instagram || "",
            tiktok: tiktok || "",
            address: address || "",
            delivery_areas: delivery_areas || "",
            delivery_fee: delivery_fee || "",
            bank_name: bank_name || "",
            account_name: account_name || "",
            account_number: account_number || "",
            payment_methods: payment_methods || "",
            recommendation_fee: recommendation_fee || "",
            updated_at: new Date().toISOString()
        };

        // Check if row 1 exists
        const { data: existing } = await supabase.from("contact_settings").select("id").limit(1);

        let opError;
        if (existing && existing.length > 0) {
            const { error } = await supabase
                .from("contact_settings")
                .update(updates)
                .eq("id", existing[0].id);
            opError = error;
        } else {
            const { error } = await supabase
                .from("contact_settings")
                .insert([{ id: 1, ...updates }]);
            opError = error;
        }

        if (opError) throw opError;

        res.json({ success: true, message: "Business details updated successfully in Supabase." });
    } catch (error) {
        console.error("UPDATE CONTACT ERROR:", error);
        res.status(500).json({ success: false, message: "Could not update contact details." });
    }
});

/* =====================================================
   ORDERS API
===================================================== */

// GET ALL ORDERS
app.get("/api/orders", async (_req, res) => {
    try {
        const { data: orders, error } = await supabase
            .from("orders")
            .select("*")
            .order("id", { ascending: false });

        if (error) throw error;
        res.json({ success: true, orders: orders || [] });
    } catch (error) {
        console.error("GET ORDERS ERROR:", error);
        res.status(500).json({ success: false, message: "Could not load orders." });
    }
});

// CREATE NEW ORDER
app.post("/api/orders", async (req, res) => {
    try {
        const {
            customer_name, email, phone, address, city, state,
            items, total, payment_method, payment_status, payment_reference
        } = req.body;

        if (!customer_name || !items || total === undefined) {
            return res.status(400).json({
                success: false,
                message: "Customer name, items, and total are required."
            });
        }

        const serializedItems = typeof items === "string" ? items : JSON.stringify(items);

        const { data: newOrder, error } = await supabase
            .from("orders")
            .insert([{
                customer_name: customer_name.trim(),
                email: email ? email.trim() : "",
                phone: phone ? phone.trim() : "",
                address: address ? address.trim() : "",
                city: city ? city.trim() : "",
                state: state ? state.trim() : "",
                items: serializedItems,
                total: Number(total),
                payment_method: payment_method || "Bank Transfer",
                payment_status: payment_status || "Pending",
                payment_reference: payment_reference || "",
                status: "Pending"
            }])
            .select()
            .single();

        if (error) throw error;

        res.status(201).json({
            success: true,
            message: "Order placed successfully.",
            order: newOrder
        });
    } catch (error) {
        console.error("CREATE ORDER ERROR:", error);
        res.status(500).json({
            success: false,
            message: error.message || "Could not place order."
        });
    }
});

// UPDATE ORDER STATUS
app.put("/api/orders/:id/status", async (req, res) => {
    try {
        const id = Number(req.params.id);
        const { status } = req.body;

        const { error } = await supabase
            .from("orders")
            .update({ status: status || "Pending" })
            .eq("id", id);

        if (error) throw error;
        res.json({ success: true, message: "Order status updated successfully." });
    } catch (error) {
        console.error("UPDATE ORDER STATUS ERROR:", error);
        res.status(500).json({ success: false, message: "Could not update order status." });
    }
});

/* =====================================================
   START SERVER
===================================================== */

app.listen(PORT, () => {
    console.log(`===============================================`);
    console.log(`L’Aura Skinsation backend running on port ${PORT}`);
    console.log(`Database connected to: Supabase Cloud PostgreSQL`);
    console.log(`Images stored in: Supabase Storage (product-images)`);
    console.log(`===============================================`);
});
