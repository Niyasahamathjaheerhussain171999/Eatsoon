# EatSoon MVP Backend Implementation

This document outlines the complete backend implementation for your EatSoon MVP, featuring all 7 core features with Firebase + AWS hybrid architecture.

## 🎯 MVP Features Implemented

### ✅ 1. Receipt Scan (OCR) - Auto-add items via receipt photo
- **Firebase Function**: `scanReceipt`
- **AWS Integration**: AWS Textract for superior OCR
- **Features**: Automatic item extraction, price detection, quantity parsing

### ✅ 2. Expiry Prediction AI - Smart color-coded expiry system
- **Firebase Function**: `predictExpiry`
- **AI Logic**: Category-based expiry prediction
- **Color Coding**: Green (7+ days), Orange (1-3 days), Red (expired/expiring today)

### ✅ 3. Notifications - Remind users before items expire
- **Scheduled Function**: `sendExpiryNotifications` (daily at 9 AM)
- **Push Notifications**: FCM integration for mobile alerts
- **Smart Filtering**: Only notifies users with expiring items

### ✅ 4. Reels System - Short food stories & item posts
- **Firebase Function**: `createReel`
- **Features**: User and shop reels, media upload, engagement tracking
- **Collections**: `reels` with likes, comments, views

### ✅ 5. B2B Upload - Shops list items easily
- **Firebase Function**: `uploadShopItem`
- **Upload Methods**: Photo, voice, barcode scanning
- **Auto-Pricing**: Automatic discount percentage calculation
- **Expiry Detection**: AI predicts expiry for shop items

### ✅ 6. Authentication - Phone OTP + Google
- **Firebase Functions**: `sendOTP`, `verifyOTP`
- **Phone Verification**: 6-digit OTP with 5-minute expiry
- **Google Auth**: Optional for shop owners
- **Security**: Rate limiting, attempt tracking

### ✅ 7. Yet-to-Expire Product Detection
- **Auto-Trigger**: `checkExpiringItems` on shop item upload
- **Smart Detection**: Items expiring within 3 days
- **User Feed**: Automatically added to reductions feed
- **Location-Based**: Notify nearby users

## 🏗️ Architecture Overview

```
Mobile App (Firebase SDK)
    ↓
Firebase Storage (images)
    ↓
Firebase Cloud Functions (orchestration)
    ↓
AWS API Gateway
    ↓
AWS Lambda (receipt processing)
    ↓
AWS Textract (OCR)
    ↓
Firebase Firestore (results)
```

## 📁 Project Structure

```
Eatsoon-Final-Backend/
├── functions/                    # Firebase Cloud Functions
│   ├── index.js                 # All MVP functions
│   └── package.json             # Dependencies
├── aws-lambda/                  # AWS Lambda Functions
│   ├── receipt-processor/       # OCR processing
│   │   ├── index.js            # Textract integration
│   │   └── package.json        # Lambda dependencies
│   └── infrastructure/          # AWS Infrastructure
│       ├── terraform/          # Infrastructure as Code
│       └── deploy.ps1           # Deployment script
└── README-MVP-IMPLEMENTATION.md
```

## 🚀 Quick Deployment

### Step 1: Deploy Firebase Functions
```bash
cd functions
npm install
firebase deploy --only functions
```

### Step 2: Deploy AWS Infrastructure
```powershell
cd aws-lambda/infrastructure
.\deploy.ps1 -FIREBASE_WEBHOOK_URL "https://us-central1-your-project.cloudfunctions.net/receiptProcessed" -FIREBASE_PROJECT_ID "your-firebase-project-id"
```

### Step 3: Configure Environment Variables
```bash
firebase functions:config:set aws.region="us-east-1"
firebase functions:config:set aws.api_gateway_url="https://your-api-gateway-url.amazonaws.com/prod"
firebase deploy --only functions
```

## 📊 Database Schema

### Firestore Collections

#### `users/{userId}`
```javascript
{
  phoneNumber: "+1234567890",
  isVerified: true,
  lastLogin: timestamp,
  createdAt: timestamp,
  preferences: {
    notifications: true,
    expiryAlerts: true
  }
}
```

#### `receipts/{receiptId}`
```javascript
{
  userId: "user123",
  imageUrl: "https://storage.googleapis.com/...",
  status: "completed", // pending, processing, completed, error
  extractedItems: [
    {
      name: "Organic Milk",
      category: "dairy",
      price: 4.99,
      quantity: "1 gallon",
      predictedExpiry: "2024-01-15",
      status: "green"
    }
  ],
  confidence: 0.85,
  createdAt: timestamp,
  processedAt: timestamp
}
```

#### `userInventory/{itemId}`
```javascript
{
  userId: "user123",
  name: "Organic Milk",
  category: "dairy",
  price: 4.99,
  quantity: "1 gallon",
  predictedExpiry: "2024-01-15",
  status: "green", // green, orange, red
  addedAt: timestamp
}
```

#### `shopItems/{itemId}`
```javascript
{
  shopId: "shop123",
  itemName: "Fresh Bread",
  category: "bakery",
  imageUrl: "https://storage.googleapis.com/...",
  voiceUrl: "https://storage.googleapis.com/...", // optional
  barcode: "1234567890", // optional
  quantity: 10,
  originalPrice: 3.99,
  discountPrice: 1.99,
  discountPercentage: 50,
  predictedExpiry: "2024-01-10",
  status: "active",
  createdAt: timestamp
}
```

#### `reductions/{reductionId}`
```javascript
{
  itemId: "item123",
  shopId: "shop123",
  itemName: "Fresh Bread",
  category: "bakery",
  originalPrice: 3.99,
  discountPrice: 1.99,
  discountPercentage: 50,
  imageUrl: "https://storage.googleapis.com/...",
  quantity: 10,
  status: "active",
  addedAt: timestamp
}
```

#### `reels/{reelId}`
```javascript
{
  userId: "user123",
  type: "user", // user or shop
  content: "Check out this amazing deal!",
  mediaUrl: "https://storage.googleapis.com/...",
  itemId: "item123", // optional
  likes: 0,
  comments: 0,
  views: 0,
  createdAt: timestamp,
  status: "active"
}
```

## 🔧 API Endpoints

### Firebase Cloud Functions

#### Receipt Scanning
```javascript
// Call from mobile app
const scanReceipt = firebase.functions().httpsCallable('scanReceipt');
const result = await scanReceipt({
  receiptId: 'receipt_123',
  imageUrl: 'https://storage.googleapis.com/...',
  userId: 'user123'
});
```

#### Expiry Prediction
```javascript
// Get expiry prediction for an item
const predictExpiry = firebase.functions().httpsCallable('predictExpiry');
const result = await predictExpiry({
  itemName: 'Organic Milk',
  category: 'dairy',
  purchaseDate: new Date()
});
```

#### Authentication
```javascript
// Send OTP
const sendOTP = firebase.functions().httpsCallable('sendOTP');
await sendOTP({ phoneNumber: '+1234567890' });

// Verify OTP
const verifyOTP = firebase.functions().httpsCallable('verifyOTP');
const result = await verifyOTP({
  phoneNumber: '+1234567890',
  otp: '123456'
});
```

#### Shop Item Upload
```javascript
// Upload item from shop
const uploadShopItem = firebase.functions().httpsCallable('uploadShopItem');
const result = await uploadShopItem({
  shopId: 'shop123',
  itemName: 'Fresh Bread',
  category: 'bakery',
  imageUrl: 'https://storage.googleapis.com/...',
  quantity: 10,
  originalPrice: 3.99,
  discountPrice: 1.99
});
```

#### Create Reel
```javascript
// Create a reel
const createReel = firebase.functions().httpsCallable('createReel');
const result = await createReel({
  userId: 'user123',
  type: 'user',
  content: 'Amazing deal on fresh bread!',
  mediaUrl: 'https://storage.googleapis.com/...',
  itemId: 'item123'
});
```

## 🧪 Testing Your Implementation

### Test Receipt Scanning
```javascript
// Test with a sample receipt
const testReceipt = {
  receiptId: 'test_123',
  imageUrl: 'https://example.com/receipt.jpg',
  userId: 'test_user'
};

const result = await scanReceipt(testReceipt);
console.log('Scanned items:', result.data.items);
```

### Test Expiry Prediction
```javascript
// Test expiry prediction
const prediction = await predictExpiry({
  itemName: 'Organic Milk',
  category: 'dairy',
  purchaseDate: new Date()
});

console.log('Expiry status:', prediction.data.status); // green, orange, red
```

### Test Shop Upload
```javascript
// Test shop item upload
const shopItem = await uploadShopItem({
  shopId: 'test_shop',
  itemName: 'Fresh Bread',
  category: 'bakery',
  imageUrl: 'https://example.com/bread.jpg',
  quantity: 5,
  originalPrice: 3.99,
  discountPrice: 1.99
});

console.log('Item uploaded:', shopItem.data.itemId);
```

## 📈 Monitoring & Analytics

### Firebase Console
- **Functions**: Monitor execution times and errors
- **Firestore**: View data and usage
- **Storage**: Check image uploads
- **Analytics**: User engagement metrics

### AWS Console
- **Lambda**: Function performance and errors
- **Textract**: OCR usage and costs
- **API Gateway**: Request metrics
- **CloudWatch**: Detailed logs

## 💰 Cost Optimization

### Firebase Costs
- **Functions**: Optimize memory and timeout
- **Firestore**: Use indexes and limit queries
- **Storage**: Implement lifecycle policies

### AWS Costs
- **Lambda**: Optimize memory allocation
- **Textract**: Monitor API usage
- **API Gateway**: Cache responses when possible

## 🔒 Security Considerations

1. **Authentication**: Phone OTP + Google Auth
2. **Authorization**: Firestore security rules
3. **Data Encryption**: In transit and at rest
4. **API Security**: Rate limiting and validation
5. **Image Security**: Secure upload and processing

## 🚀 Next Steps

1. **Deploy the backend** using the deployment scripts
2. **Test all functions** with sample data
3. **Integrate with mobile app** using Firebase SDKs
4. **Monitor performance** and optimize as needed
5. **Scale infrastructure** based on user growth

## 📞 Support

For issues with the MVP implementation:
1. Check Firebase Function logs
2. Monitor AWS Lambda logs
3. Verify environment variables
4. Test individual functions
5. Review the troubleshooting section

---

**Your EatSoon MVP backend is now ready for UK launch in 2025!** 🎉

All 7 core features are implemented and ready for integration with your mobile app frontend.



