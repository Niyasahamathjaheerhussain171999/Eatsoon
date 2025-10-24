# EatSoon MVP Backend Plan - London Launch 2025

## 🎯 **Core Goal**
Validate the business model quickly and build a foundation for high growth in a targeted London zone.

## 📊 **Key Success Metric**
Successfully processing a user's receipt scan end-to-end, enabling shops to list discounted items visible to local users, and allowing shops to reliably mark items as sold via QR code scan.

---

## 🏗️ **MVP Backend Architecture**

### **Tech Stack: Hybrid Firebase + AWS**
- **Firebase**: Auth, Storage, Firestore, FCM, Scheduled Functions
- **AWS**: Lambda for scan processing, Rekognition
- **Target Zone**: London (optimized for local area queries)

---

## 🛒 **B2C Receipt Processing**

### **Flow:**
```
Image Upload → Firebase Storage → AWS Lambda → AWS Rekognition → Firestore → Product Parsing → Expiry Prediction
```

### **Implementation:**

#### **1. Image Upload Trigger**
```javascript
// Firebase Storage trigger
exports.processReceiptImage = onFinalize(async (object) => {
  const filePath = object.name;
  const imageUrl = `https://storage.googleapis.com/${object.bucket}/${filePath}`;
  
  // Trigger AWS Lambda for OCR processing
  await triggerAWSProcessing(imageUrl, filePath);
});
```

#### **2. AWS Lambda OCR Processing**
```javascript
// AWS Lambda function
exports.handler = async (event) => {
  const { imageUrl, filePath } = event;
  
  // AWS Rekognition for OCR
  const textResult = await rekognition.detectText({
    Image: { S3Object: { Bucket: bucket, Name: filePath } }
  }).promise();
  
  // Extract raw text
  const rawText = textResult.TextDetections
    .filter(detection => detection.Type === 'LINE')
    .map(detection => detection.DetectedText)
    .join('\n');
  
  // Save to Firestore
  await saveToFirestore('receipt_scans', {
    imageUrl: imageUrl,
    rawText: rawText,
    status: 'processed',
    processedAt: new Date().toISOString()
  });
};
```

#### **3. Product Parsing (Separate Function)**
```javascript
// Separate function for product parsing
exports.parseProducts = onDocumentCreated('receipt_scans/{scanId}', async (event) => {
  const scanData = event.data.data();
  const rawText = scanData.rawText;
  
  // Parse products from raw text
  const products = await parseProductNames(rawText);
  
  // Save parsed products
  await saveParsedProducts(scanData.userId, products);
});
```

#### **4. Expiry Prediction**
```javascript
// Expiry prediction function
exports.predictExpiry = onDocumentCreated('parsed_products/{productId}', async (event) => {
  const product = event.data.data();
  
  // Predict expiry for packaged goods
  const expiryDate = await predictProductExpiry(product.name, product.category);
  
  // Save final processed item
  await saveProcessedItem(product.userId, {
    ...product,
    predictedExpiry: expiryDate,
    requiresConfirmation: isFreshItem(product.category)
  });
});
```

---

## 🏪 **B2B Product Upload (Assisted Manual)**

### **Endpoints/Functions:**

#### **1. Barcode Lookup**
```javascript
exports.lookupBarcode = onCall(async (request) => {
  const { barcode } = request.data;
  
  // Connect to product database API
  const productInfo = await fetchProductDatabase(barcode);
  
  return {
    success: true,
    product: {
      name: productInfo.name,
      category: productInfo.category,
      brand: productInfo.brand
    }
  };
});
```

#### **2. Save Product Details**
```javascript
exports.saveProduct = onCall(async (request) => {
  const { shopId, productName, category, expiryDate, quantity, price } = request.data;
  
  const productId = `product_${Date.now()}`;
  
  await admin.firestore().collection('products').doc(productId).set({
    id: productId,
    shopId: shopId,
    name: productName,
    category: category,
    expiryDate: expiryDate,
    quantity: quantity,
    price: price,
    status: 'available',
    createdAt: admin.firestore.FieldValue.serverTimestamp()
  });
  
  return { success: true, productId: productId };
});
```

#### **3. CSV Upload Processing**
```javascript
// Triggered by CSV upload to Firebase Storage
exports.processCSVUpload = onFinalize(async (object) => {
  if (object.contentType === 'text/csv') {
    const csvData = await downloadCSV(object);
    const products = await parseCSV(csvData);
    
    // Batch save products
    await batchSaveProducts(products);
  }
});
```

---

## 🏷️ **B2B Discounting & Feed**

### **Implementation:**

#### **1. Manual Discount Flagging**
```javascript
exports.flagProductDiscount = onCall(async (request) => {
  const { productId, discountPercentage, shopId } = request.data;
  
  await admin.firestore().collection('products').doc(productId).update({
    discounted: true,
    discountPercentage: discountPercentage,
    discountedAt: admin.firestore.FieldValue.serverTimestamp()
  });
  
  // Add to local area feed
  await addToLocalFeed(shopId, productId);
  
  return { success: true };
});
```

#### **2. Local Area Feed Queries**
```javascript
exports.getLocalFeed = onCall(async (request) => {
  const { userLat, userLng, radiusKm } = request.data;
  
  // Query shops within radius
  const nearbyShops = await getShopsInRadius(userLat, userLng, radiusKm);
  
  // Get discounted products from nearby shops
  const discountedProducts = await getDiscountedProducts(nearbyShops);
  
  return {
    success: true,
    products: discountedProducts,
    count: discountedProducts.length
  };
});
```

---

## 📱 **B2C Deal Redemption (QR Code)**

### **Implementation:**

#### **1. QR Code Generation**
```javascript
exports.generateQRCode = onCall(async (request) => {
  const { userId, productId, shopId } = request.data;
  
  const qrData = {
    userId: userId,
    productId: productId,
    shopId: shopId,
    timestamp: Date.now(),
    code: generateUniqueCode()
  };
  
  // Save QR code data
  await admin.firestore().collection('qr_codes').doc(qrData.code).set(qrData);
  
  return {
    success: true,
    qrCodeData: qrData
  };
});
```

#### **2. QR Code Validation & Redemption**
```javascript
exports.redeemQRCode = onCall(async (request) => {
  const { qrCode } = request.data;
  
  // Validate QR code
  const qrData = await admin.firestore().collection('qr_codes').doc(qrCode).get();
  
  if (!qrData.exists) {
    throw new Error('Invalid QR code');
  }
  
  const data = qrData.data();
  
  // Check if product is still available
  const product = await admin.firestore().collection('products').doc(data.productId).get();
  
  if (product.data().status !== 'available') {
    throw new Error('Product no longer available');
  }
  
  // Update product status to sold
  await admin.firestore().collection('products').doc(data.productId).update({
    status: 'sold',
    soldTo: data.userId,
    soldAt: admin.firestore.FieldValue.serverTimestamp()
  });
  
  // Record transaction
  await recordTransaction(data);
  
  return { success: true, message: 'Product redeemed successfully!' };
});
```

---

## 🔔 **B2C Smart Alerts**

### **Implementation:**

#### **Scheduled Daily Function**
```javascript
exports.sendExpiryAlerts = onSchedule('0 9 * * *', async (event) => {
  // Query products nearing expiry
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  
  const expiringProducts = await admin.firestore()
    .collection('processed_items')
    .where('predictedExpiry', '<=', tomorrow.toISOString().split('T')[0])
    .get();
  
  // Group by user
  const userAlerts = {};
  expiringProducts.forEach(doc => {
    const item = doc.data();
    if (!userAlerts[item.userId]) {
      userAlerts[item.userId] = [];
    }
    userAlerts[item.userId].push(item);
  });
  
  // Send push notifications
  for (const [userId, items] of Object.entries(userAlerts)) {
    await sendPushNotification(userId, {
      title: 'Items Expiring Soon!',
      body: `You have ${items.length} items expiring tomorrow. Check your inventory!`
    });
  }
});
```

---

## 💳 **Subscription System**

### **Implementation:**

#### **1. Stripe Webhook Handler**
```javascript
exports.handleStripeWebhook = onRequest(async (request, response) => {
  const sig = request.headers['stripe-signature'];
  const event = stripe.webhooks.constructEvent(request.body, sig, process.env.STRIPE_WEBHOOK_SECRET);
  
  switch (event.type) {
    case 'customer.subscription.created':
      await handleSubscriptionCreated(event.data.object);
      break;
    case 'customer.subscription.updated':
      await handleSubscriptionUpdated(event.data.object);
      break;
    case 'customer.subscription.deleted':
      await handleSubscriptionDeleted(event.data.object);
      break;
  }
  
  response.status(200).send('OK');
});
```

#### **2. Subscription Status Check**
```javascript
exports.checkSubscriptionStatus = onCall(async (request) => {
  const { userId, userType } = request.data; // 'b2c' or 'b2b'
  
  const subscription = await admin.firestore()
    .collection('subscriptions')
    .doc(userId)
    .get();
  
  if (!subscription.exists) {
    return { hasSubscription: false };
  }
  
  const data = subscription.data();
  const isActive = data.status === 'active' && data.expiresAt > Date.now();
  
  return {
    hasSubscription: isActive,
    plan: data.plan,
    expiresAt: data.expiresAt
  };
});
```

---

## 💰 **Revenue Model Implementation**

### **Pricing:**
- **B2C Premium**: £1.99/month
- **B2B Subscription**: £9.99/month

### **Revenue Tracking:**
```javascript
exports.trackRevenue = onDocumentCreated('transactions/{transactionId}', async (event) => {
  const transaction = event.data.data();
  
  // Update revenue analytics
  await admin.firestore().collection('revenue_analytics').doc('monthly').update({
    [transaction.type]: admin.firestore.FieldValue.increment(transaction.amount),
    totalRevenue: admin.firestore.FieldValue.increment(transaction.amount),
    lastUpdated: admin.firestore.FieldValue.serverTimestamp()
  });
});
```

---

## 🗄️ **Firestore Schema (London Optimized)**

### **Collections:**

#### **B2C Collections:**
```javascript
// receipt_scans
{
  id: "scan_123",
  userId: "user_456",
  imageUrl: "https://storage.googleapis.com/...",
  rawText: "Tesco receipt text...",
  status: "processed",
  createdAt: timestamp
}

// processed_items
{
  id: "item_789",
  userId: "user_456",
  name: "Organic Milk",
  category: "dairy",
  predictedExpiry: "2024-01-15",
  requiresConfirmation: false,
  createdAt: timestamp
}
```

#### **B2B Collections:**
```javascript
// products
{
  id: "product_123",
  shopId: "shop_456",
  name: "Fresh Bread",
  category: "bakery",
  expiryDate: "2024-01-12",
  quantity: 10,
  price: 3.99,
  status: "available", // available, sold
  discounted: false,
  discountPercentage: 0,
  createdAt: timestamp
}

// shops
{
  id: "shop_456",
  name: "Tesco Express",
  location: {
    lat: 51.5074,
    lng: -0.1278,
    address: "123 London Street"
  },
  subscriptionStatus: "active",
  createdAt: timestamp
}
```

#### **System Collections:**
```javascript
// qr_codes
{
  id: "qr_123",
  userId: "user_456",
  productId: "product_789",
  shopId: "shop_456",
  timestamp: 1640995200000,
  status: "active" // active, used, expired
}

// subscriptions
{
  id: "user_456",
  type: "b2c", // b2c or b2b
  plan: "premium",
  status: "active",
  amount: 1.99,
  expiresAt: timestamp
}
```

---

## 🚀 **Deployment Plan**

### **Phase 1: Core B2C (Week 1-2)**
1. Deploy receipt processing pipeline
2. Implement product parsing and expiry prediction
3. Set up smart alerts system

### **Phase 2: B2B Features (Week 3-4)**
1. Deploy product upload system
2. Implement discounting and local feed
3. Set up QR code redemption

### **Phase 3: Revenue Systems (Week 5-6)**
1. Deploy subscription system
2. Implement revenue tracking
3. Set up analytics and monitoring

---

## 📊 **Success Metrics**

### **Technical Metrics:**
- Receipt processing success rate: >95%
- QR code redemption success rate: >99%
- Alert delivery rate: >98%

### **Business Metrics:**
- B2C subscription conversion: >5%
- B2B subscription conversion: >10%
- Monthly recurring revenue: £10,000+

---

## 🎯 **London Launch Strategy**

### **Target Zone:**
- Central London (Zone 1-2)
- 100+ shops within 5km radius
- 10,000+ potential users

### **Key Features for Launch:**
1. **Receipt scanning** for B2C users
2. **Product upload** for B2B shops
3. **QR code redemption** for seamless transactions
4. **Smart alerts** for user engagement
5. **Subscription system** for revenue generation

---

**Your EatSoon MVP Backend is now ready for London launch 2025!** 🚀

This plan focuses on realistic, achievable features that will validate your business model quickly and build a strong foundation for high growth.



