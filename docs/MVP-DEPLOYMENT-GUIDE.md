# EatSoon MVP Backend Deployment Guide - London Launch

## 🎯 **Deployment Overview**

This guide will deploy your EatSoon MVP Backend for London launch with the exact features specified in your plan.

## 📋 **Prerequisites**

1. **Firebase Project** with Authentication, Storage, and Firestore enabled
2. **AWS Account** with appropriate permissions
3. **Development Tools**:
   - Node.js 18+
   - Firebase CLI (`npm install -g firebase-tools`)
   - AWS CLI (`aws configure`)
   - Terraform (for infrastructure)

---

## 🚀 **Phase 1: Core B2C Receipt Processing (Week 1-2)**

### **Step 1: Deploy Firebase Functions**

```bash
cd functions
npm install
firebase deploy --only functions
```

### **Step 2: Deploy AWS Lambda OCR Processing**

```bash
cd aws-lambda/receipt-processor
npm install
zip -r receipt-processor.zip .
aws lambda create-function \
  --function-name eatsoon-receipt-processor \
  --runtime nodejs18.x \
  --role arn:aws:iam::YOUR_ACCOUNT_ID:role/lambda-execution-role \
  --handler index.handler \
  --zip-file fileb://receipt-processor.zip
```

### **Step 3: Configure Environment Variables**

```bash
# Firebase Functions
firebase functions:config:set aws.region="us-east-1"
firebase functions:config:set aws.lambda_function_name="eatsoon-receipt-processor"

# AWS Lambda
aws lambda update-function-configuration \
  --function-name eatsoon-receipt-processor \
  --environment Variables='{
    "FIREBASE_WEBHOOK_URL":"https://us-central1-your-project.cloudfunctions.net/processOCRResult",
    "FIREBASE_PROJECT_ID":"your-firebase-project-id"
  }'
```

### **Step 4: Test Receipt Processing**

```javascript
// Test the complete flow
const testReceipt = {
  receiptId: 'test_123',
  imageUrl: 'https://example.com/receipt.jpg',
  userId: 'test_user'
};

const result = await scanReceipt(testReceipt);
console.log('Receipt processed:', result.data);
```

---

## 🏪 **Phase 2: B2B Product Upload (Week 3-4)**

### **Step 1: Deploy B2B Functions**

The B2B functions are already included in the main functions file. Deploy them:

```bash
firebase deploy --only functions
```

### **Step 2: Test B2B Product Upload**

```javascript
// Test barcode lookup
const barcodeResult = await lookupBarcode({
  barcode: '1234567890'
});

// Test product save
const saveResult = await saveProduct({
  shopId: 'shop_123',
  productName: 'Fresh Bread',
  category: 'bakery',
  expiryDate: '2024-01-15',
  quantity: 10,
  price: 3.99
});
```

### **Step 3: Test CSV Upload**

Upload a CSV file to Firebase Storage to test the CSV processing function.

---

## 📱 **Phase 3: QR Code Redemption (Week 5-6)**

### **Step 1: Test QR Code Generation**

```javascript
// Generate QR code
const qrResult = await generateQRCode({
  userId: 'user_123',
  productId: 'product_456',
  shopId: 'shop_789'
});

console.log('QR Code Data:', qrResult.data.qrCodeData);
```

### **Step 2: Test QR Code Redemption**

```javascript
// Redeem QR code
const redeemResult = await redeemQRCode({
  qrCode: 'qr_123'
});

console.log('Redemption Result:', redeemResult.data);
```

---

## 🔔 **Phase 4: Smart Alerts (Week 7-8)**

### **Step 1: Deploy Scheduled Function**

```bash
firebase deploy --only functions:sendExpiryAlerts
```

### **Step 2: Test Smart Alerts**

```javascript
// Create test items with expiry dates
await admin.firestore().collection('processed_items').add({
  userId: 'test_user',
  items: [
    {
      name: 'Organic Milk',
      predictedExpiry: '2024-01-15', // Tomorrow
      requiresConfirmation: false
    }
  ]
});

// The scheduled function will run daily at 9 AM
```

---

## 💳 **Phase 5: Subscription System (Week 9-10)**

### **Step 1: Setup Stripe Integration**

```bash
# Install Stripe
npm install stripe

# Set environment variables
firebase functions:config:set stripe.secret_key="sk_test_..."
firebase functions:config:set stripe.webhook_secret="whsec_..."
```

### **Step 2: Test Subscription Webhooks**

```javascript
// Test subscription creation
const subscriptionResult = await handleStripeWebhook({
  type: 'customer.subscription.created',
  data: {
    object: {
      id: 'sub_123',
      customer: 'cus_456',
      status: 'active'
    }
  }
});
```

---

## 🗄️ **Phase 6: Firestore Schema Setup (Week 11-12)**

### **Step 1: Create Collections**

```javascript
// Create Firestore collections with proper indexes
const collections = [
  'receipt_scans',
  'parsed_products', 
  'processed_items',
  'products',
  'shops',
  'qr_codes',
  'subscriptions',
  'revenue_analytics'
];

// Set up indexes for London zone queries
await admin.firestore().collection('shops').doc('indexes').set({
  location: 'london_zone_1_2',
  radius: '5km',
  shops: ['shop_1', 'shop_2', 'shop_3']
});
```

### **Step 2: Setup Security Rules**

```javascript
// Firestore security rules
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    // B2C users can only access their own data
    match /receipt_scans/{scanId} {
      allow read, write: if request.auth != null && request.auth.uid == resource.data.userId;
    }
    
    // B2B shops can only access their own data
    match /products/{productId} {
      allow read, write: if request.auth != null && request.auth.uid == resource.data.shopId;
    }
    
    // Public read access for local feed
    match /products/{productId} {
      allow read: if resource.data.status == 'available';
    }
  }
}
```

---

## 📊 **Phase 7: Analytics & Monitoring (Week 13-14)**

### **Step 1: Setup Revenue Tracking**

```javascript
// Test revenue tracking
const revenueResult = await trackRevenue({
  type: 'b2c_subscription',
  amount: 1.99,
  userId: 'user_123'
});
```

### **Step 2: Setup Monitoring**

```bash
# Setup CloudWatch monitoring
aws cloudwatch put-metric-alarm \
  --alarm-name "EatSoon-Lambda-Errors" \
  --alarm-description "Lambda function errors" \
  --metric-name Errors \
  --namespace AWS/Lambda \
  --statistic Sum \
  --period 300 \
  --threshold 5 \
  --comparison-operator GreaterThanThreshold
```

---

## 🧪 **Testing Checklist**

### **B2C Receipt Processing:**
- [ ] Image upload triggers processing
- [ ] AWS Lambda processes OCR
- [ ] Product parsing works correctly
- [ ] Expiry prediction is accurate
- [ ] Items saved to user inventory

### **B2B Product Upload:**
- [ ] Barcode lookup works
- [ ] Product save functionality
- [ ] CSV upload processing
- [ ] Discount flagging works

### **QR Code Redemption:**
- [ ] QR code generation
- [ ] QR code validation
- [ ] Product status update
- [ ] Transaction recording

### **Smart Alerts:**
- [ ] Scheduled function runs daily
- [ ] Expiry detection works
- [ ] Push notifications sent
- [ ] User engagement tracking

### **Subscription System:**
- [ ] Stripe webhook handling
- [ ] Subscription status updates
- [ ] Revenue tracking
- [ ] Analytics collection

---

## 🎯 **Success Metrics**

### **Technical Metrics:**
- Receipt processing success rate: >95%
- QR code redemption success rate: >99%
- Alert delivery rate: >98%
- Function execution time: <30 seconds

### **Business Metrics:**
- B2C subscription conversion: >5%
- B2B subscription conversion: >10%
- Monthly recurring revenue: £10,000+
- User retention rate: >70%

---

## 🚀 **London Launch Strategy**

### **Target Zone:**
- Central London (Zone 1-2)
- 100+ shops within 5km radius
- 10,000+ potential users

### **Launch Sequence:**
1. **Week 1-2**: Deploy B2C receipt processing
2. **Week 3-4**: Deploy B2B product upload
3. **Week 5-6**: Deploy QR code redemption
4. **Week 7-8**: Deploy smart alerts
5. **Week 9-10**: Deploy subscription system
6. **Week 11-12**: Setup Firestore schema
7. **Week 13-14**: Setup analytics and monitoring

### **Go-Live Checklist:**
- [ ] All functions deployed and tested
- [ ] AWS Lambda processing working
- [ ] Firestore schema optimized
- [ ] Security rules configured
- [ ] Monitoring setup complete
- [ ] Revenue tracking active
- [ ] Analytics dashboard ready

---

## 🎉 **Ready for London Launch 2025!**

Your EatSoon MVP Backend is now ready for deployment with:

✅ **B2C Receipt Processing** - Image upload → OCR → Product parsing → Expiry prediction
✅ **B2B Product Upload** - Barcode lookup → Product save → CSV processing
✅ **QR Code Redemption** - Generation → Validation → Status update
✅ **Smart Alerts** - Daily scheduled function → Expiry detection → Push notifications
✅ **Subscription System** - Stripe integration → Webhook handling → Revenue tracking
✅ **London Optimization** - Zone 1-2 targeting → Local area queries → 5km radius

**Follow this deployment guide step-by-step for a successful London launch!** 🚀



