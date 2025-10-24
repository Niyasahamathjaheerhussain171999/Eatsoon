const {setGlobalOptions} = require("firebase-functions");
const {onRequest, onCall} = require("firebase-functions/v2/https");
const {onDocumentCreated, onDocumentUpdated} = require("firebase-functions/v2/firestore");
const {onSchedule} = require("firebase-functions/v2/scheduler");
const logger = require("firebase-functions/logger");
const admin = require("firebase-admin");
const axios = require("axios");

// Initialize Firebase Admin
admin.initializeApp();

// Set global options for cost control
setGlobalOptions({ maxInstances: 10 });

// AWS Configuration
const AWS_REGION = process.env.AWS_REGION || "us-east-1";
const AWS_ACCESS_KEY_ID = process.env.AWS_ACCESS_KEY_ID;
const AWS_SECRET_ACCESS_KEY = process.env.AWS_SECRET_ACCESS_KEY;

/**
 * MVP B2C RECEIPT PROCESSING - London Launch Optimized
 * Trigger: Image upload to Firebase Storage
 * Backend: AWS Lambda + Rekognition for OCR
 */

/**
 * 1. Process Receipt Image (Storage Trigger)
 */
exports.processReceiptImage = onFinalize(async (object) => {
  const filePath = object.name;
  const imageUrl = `https://storage.googleapis.com/${object.bucket}/${filePath}`;
  
  try {
    logger.info("Processing receipt image", { filePath, imageUrl });
    
    // Create receipt scan document
    const scanId = `scan_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    const scanRef = admin.firestore().collection("receipt_scans").doc(scanId);
    
    await scanRef.set({
      id: scanId,
      filePath: filePath,
      imageUrl: imageUrl,
      status: "processing",
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });
    
    // Trigger AWS Lambda for OCR processing
    await triggerAWSProcessing(imageUrl, scanId);
    
    logger.info("Receipt image processing initiated", { scanId });
    
  } catch (error) {
    logger.error("Error processing receipt image", { error: error.message });
  }
});

/**
 * 2. AWS Lambda OCR Processing (Called by Lambda)
 */
exports.processOCRResult = onRequest(async (request, response) => {
  if (request.method !== "POST") {
    response.status(405).send("Method not allowed");
    return;
  }
  
  try {
    const { scanId, rawText, confidence } = request.body;
    
    // Update receipt scan with OCR result
    await admin.firestore().collection("receipt_scans").doc(scanId).update({
      rawText: rawText,
      confidence: confidence,
      status: "ocr_completed",
      processedAt: admin.firestore.FieldValue.serverTimestamp()
    });
    
    logger.info("OCR result processed", { scanId, confidence });
    response.status(200).send("OCR result processed successfully");
    
  } catch (error) {
    logger.error("Error processing OCR result", { error: error.message });
    response.status(500).send("Internal server error");
  }
});

/**
 * 3. Product Parsing (Separate Function - Lifeng)
 */
exports.parseProducts = onDocumentUpdated("receipt_scans/{scanId}", async (event) => {
  const beforeData = event.data.before.data();
  const afterData = event.data.after.data();
  
  // Only process when OCR is completed
  if (beforeData.status === "processing" && afterData.status === "ocr_completed") {
    const { rawText, scanId } = afterData;
    
    try {
      logger.info("Starting product parsing", { scanId });
      
      // Parse products from raw text
      const products = await parseProductNames(rawText);
      
      // Save parsed products
      await admin.firestore().collection("parsed_products").doc(scanId).set({
        scanId: scanId,
        products: products,
        status: "parsed",
        parsedAt: admin.firestore.FieldValue.serverTimestamp()
      });
      
      // Update receipt scan status
      await admin.firestore().collection("receipt_scans").doc(scanId).update({
        status: "products_parsed",
        productsCount: products.length
      });
      
      logger.info("Products parsed successfully", { scanId, productsCount: products.length });
      
    } catch (error) {
      logger.error("Error parsing products", { scanId, error: error.message });
    }
  }
});

/**
 * 4. Expiry Prediction (Separate Function)
 */
exports.predictExpiry = onDocumentCreated("parsed_products/{productId}", async (event) => {
  const { scanId, products } = event.data.data();
  
  try {
    logger.info("Starting expiry prediction", { scanId, productsCount: products.length });
    
    const processedItems = [];
    
    for (const product of products) {
      // Predict expiry for packaged goods
      const expiryDate = await predictProductExpiry(product.name, product.category);
      
      // Check if fresh item requires user confirmation
      const requiresConfirmation = isFreshItem(product.category);
      
      processedItems.push({
        ...product,
        predictedExpiry: expiryDate,
        requiresConfirmation: requiresConfirmation,
        confidence: calculateConfidence(product.name, product.category)
      });
    }
    
    // Save processed items
    await admin.firestore().collection("processed_items").doc(scanId).set({
      scanId: scanId,
      items: processedItems,
      status: "completed",
      processedAt: admin.firestore.FieldValue.serverTimestamp()
    });
    
    // Update receipt scan status
    await admin.firestore().collection("receipt_scans").doc(scanId).update({
      status: "completed",
      finalItemsCount: processedItems.length
    });
    
    logger.info("Expiry prediction completed", { scanId, itemsCount: processedItems.length });
    
  } catch (error) {
    logger.error("Error predicting expiry", { scanId, error: error.message });
  }
});

/**
 * 5. Manual Receipt Scan (Fallback for testing)
 */
exports.scanReceipt = onCall(async (request) => {
  const { receiptId, imageUrl, userId } = request.data;
  
  if (!receiptId || !imageUrl || !userId) {
    throw new Error("Missing required parameters: receiptId, imageUrl, userId");
  }

  try {
    logger.info("Starting manual receipt scan", { receiptId, userId });

    // Create receipt document
    const receiptRef = admin.firestore().collection("receipts").doc(receiptId);
    await receiptRef.set({
      userId: userId,
      imageUrl: imageUrl,
      status: "processing",
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });

    // Process with AWS
    const textractResult = await processReceiptWithAWS(imageUrl);
    
    // Parse receipt data
    const receiptData = await parseReceiptData(textractResult);
    
    // Save results
    await receiptRef.update({
      status: "completed",
      extractedItems: receiptData.items,
      confidence: receiptData.confidence,
      totalItems: receiptData.items.length,
      processedAt: admin.firestore.FieldValue.serverTimestamp()
    });

    // Add items to user's inventory
    await addItemsToUserInventory(userId, receiptData.items);

    logger.info("Manual receipt scan completed", { receiptId, itemsCount: receiptData.items.length });
    
    return { 
      success: true, 
      receiptId: receiptId,
      itemsCount: receiptData.items.length,
      items: receiptData.items
    };
    
  } catch (error) {
    logger.error("Error scanning receipt", { receiptId, error: error.message });
    throw new Error(`Failed to scan receipt: ${error.message}`);
  }
});

/**
 * 2. EXPIRY PREDICTION AI - Realistic expiry system with actual product dates
 * Phase 1: Barcode scanning + product database lookup
 * Phase 2: POS integration for exact expiry dates
 */
exports.predictExpiry = onCall(async (request) => {
  const { itemName, category, purchaseDate, barcode, productImage } = request.data;
  
  try {
    let prediction;
    
    // Phase 1: Try barcode lookup first
    if (barcode) {
      prediction = await getExpiryFromBarcode(barcode, purchaseDate);
    }
    
    // Phase 2: Try product image analysis
    if (!prediction && productImage) {
      prediction = await getExpiryFromImage(productImage, itemName);
    }
    
    // Phase 3: Fallback to smart category-based prediction
    if (!prediction) {
      prediction = await smartCategoryPrediction(itemName, category, purchaseDate);
    }
    
    return {
      itemName: itemName,
      predictedExpiry: prediction.expiryDate,
      daysUntilExpiry: prediction.daysUntilExpiry,
      status: prediction.status, // green, orange, red
      confidence: prediction.confidence,
      source: prediction.source, // 'barcode', 'image', 'category', 'pos'
      actualExpiryDate: prediction.actualExpiryDate || null
    };
    
  } catch (error) {
    logger.error("Error predicting expiry", { error: error.message });
    throw new Error(`Failed to predict expiry: ${error.message}`);
  }
});

/**
 * Barcode scanning for exact product information
 */
exports.scanBarcode = onCall(async (request) => {
  const { barcode, userId } = request.data;
  
  try {
    // Look up product in database
    const productInfo = await getProductFromBarcode(barcode);
    
    if (productInfo) {
      // Calculate expiry based on production date and shelf life
      const expiryDate = calculateExactExpiry(productInfo.productionDate, productInfo.shelfLife);
      
      return {
        success: true,
        product: {
          name: productInfo.name,
          brand: productInfo.brand,
          category: productInfo.category,
          barcode: barcode,
          shelfLife: productInfo.shelfLife,
          productionDate: productInfo.productionDate,
          predictedExpiry: expiryDate,
          daysUntilExpiry: Math.ceil((new Date(expiryDate) - new Date()) / (24 * 60 * 60 * 1000)),
          status: getExpiryStatus(expiryDate),
          confidence: 0.95, // High confidence for barcode lookup
          source: 'barcode'
        }
      };
    } else {
      // Product not found in database
      return {
        success: false,
        message: "Product not found in database. Please add product information manually.",
        barcode: barcode
      };
    }
    
  } catch (error) {
    logger.error("Error scanning barcode", { error: error.message });
    throw new Error(`Failed to scan barcode: ${error.message}`);
  }
});

/**
 * Add product to database (for shops and users)
 */
exports.addProductToDatabase = onCall(async (request) => {
  const { barcode, productName, brand, category, shelfLife, productionDate, shopId } = request.data;
  
  try {
    const productId = `product_${barcode}_${Date.now()}`;
    
    const productData = {
      id: productId,
      barcode: barcode,
      name: productName,
      brand: brand,
      category: category,
      shelfLife: shelfLife, // in days
      productionDate: productionDate,
      addedBy: shopId || 'user',
      addedAt: admin.firestore.FieldValue.serverTimestamp(),
      verified: false, // Needs verification
      usageCount: 0
    };
    
    await admin.firestore().collection("productDatabase").doc(productId).set(productData);
    
    logger.info("Product added to database", { productId, barcode });
    
    return { success: true, productId: productId };
    
  } catch (error) {
    logger.error("Error adding product to database", { error: error.message });
    throw new Error(`Failed to add product: ${error.message}`);
  }
});

/**
 * POS Integration - Get exact expiry dates from shop systems
 */
exports.getExpiryFromPOS = onCall(async (request) => {
  const { shopId, barcode, itemName } = request.data;
  
  try {
    // This would integrate with shop's POS system
    const posData = await queryPOSSystem(shopId, barcode, itemName);
    
    if (posData && posData.expiryDate) {
      return {
        success: true,
        itemName: itemName,
        actualExpiryDate: posData.expiryDate,
        daysUntilExpiry: Math.ceil((new Date(posData.expiryDate) - new Date()) / (24 * 60 * 60 * 1000)),
        status: getExpiryStatus(posData.expiryDate),
        confidence: 1.0, // 100% confidence from POS
        source: 'pos',
        shopId: shopId
      };
    } else {
      return {
        success: false,
        message: "Expiry date not found in POS system"
      };
    }
    
  } catch (error) {
    logger.error("Error getting expiry from POS", { error: error.message });
    throw new Error(`Failed to get expiry from POS: ${error.message}`);
  }
});

/**
 * 3. NOTIFICATIONS - Remind users before items expire
 */
exports.sendExpiryNotifications = onSchedule("0 9 * * *", async (event) => {
  logger.info("Starting daily expiry notification check");
  
  try {
    const users = await getUsersWithExpiringItems();
    
    for (const user of users) {
      await sendExpiryNotification(user);
    }
    
    logger.info(`Sent expiry notifications to ${users.length} users`);
    
  } catch (error) {
    logger.error("Error sending expiry notifications", { error: error.message });
  }
});

/**
 * 4. REELS SYSTEM - Short food stories & item posts
 */
exports.createReel = onCall(async (request) => {
  const { userId, type, content, mediaUrl, itemId } = request.data;
  
  try {
    const reelId = `reel_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    
    const reelData = {
      id: reelId,
      userId: userId,
      type: type, // 'user' or 'shop'
      content: content,
      mediaUrl: mediaUrl,
      itemId: itemId,
      likes: 0,
      comments: 0,
      views: 0,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      status: 'active'
    };
    
    await admin.firestore().collection("reels").doc(reelId).set(reelData);
    
    logger.info("Reel created successfully", { reelId, userId, type });
    
    return { success: true, reelId: reelId };
    
  } catch (error) {
    logger.error("Error creating reel", { error: error.message });
    throw new Error(`Failed to create reel: ${error.message}`);
  }
});

/**
 * 5. B2B UPLOAD - Shop owners scan vendor purchase bills (Cadbury, Nestle, Hovis)
 * This is the REAL approach - shops get purchase bills from vendors
 */
exports.scanVendorBill = onCall(async (request) => {
  const { shopId, vendorName, billImageUrl, uploadedBy } = request.data;
  
  if (!shopId || !vendorName || !billImageUrl) {
    throw new Error("Missing required parameters: shopId, vendorName, billImageUrl");
  }

  try {
    logger.info("Starting vendor bill scan", { shopId, vendorName, uploadedBy });

    // Create vendor bill document
    const billId = `bill_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    const billRef = admin.firestore().collection("vendorBills").doc(billId);
    
    await billRef.set({
      id: billId,
      shopId: shopId,
      vendorName: vendorName,
      billImageUrl: billImageUrl,
      uploadedBy: uploadedBy,
      status: "processing",
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });

    // Process vendor bill with AI
    const billData = await processVendorBill(billImageUrl, vendorName);
    
    // Save results
    await billRef.update({
      status: "completed",
      extractedProducts: billData.products,
      totalProducts: billData.products.length,
      processedAt: admin.firestore.FieldValue.serverTimestamp()
    });

    // Add products to shop inventory with expiry dates
    await addProductsToShopInventory(shopId, billData.products);

    // Set up expiry alerts for shop owner and staff
    await setupShopExpiryAlerts(shopId, billData.products);

    logger.info("Vendor bill processed successfully", { 
      billId, 
      shopId, 
      vendorName,
      productsCount: billData.products.length 
    });
    
    return { 
      success: true, 
      billId: billId,
      productsCount: billData.products.length,
      products: billData.products,
      message: `Successfully processed ${billData.products.length} products from ${vendorName} bill!`
    };
    
  } catch (error) {
    logger.error("Error processing vendor bill", { shopId, error: error.message });
    throw new Error(`Failed to process vendor bill: ${error.message}`);
  }
});

/**
 * Shop staff can mark products for discount
 */
exports.markProductForDiscount = onCall(async (request) => {
  const { shopId, productId, discountPercentage, staffId, reason } = request.data;
  
  try {
    // Update product with discount
    await admin.firestore().collection("shopInventory").doc(productId).update({
      discountPercentage: discountPercentage,
      discountPrice: calculateDiscountPrice(productId, discountPercentage),
      markedForDiscount: true,
      markedBy: staffId,
      discountReason: reason,
      markedAt: admin.firestore.FieldValue.serverTimestamp()
    });

    // Add to reductions feed for users
    await addToReductionsFeed({
      shopId: shopId,
      productId: productId,
      discountPercentage: discountPercentage
    });

    // Notify nearby users about new discount
    await notifyNearbyUsersAboutDiscount(shopId, productId);

    logger.info("Product marked for discount", { 
      shopId, 
      productId, 
      discountPercentage,
      staffId 
    });
    
    return { success: true, message: "Product marked for discount successfully!" };
    
  } catch (error) {
    logger.error("Error marking product for discount", { error: error.message });
    throw new Error(`Failed to mark product for discount: ${error.message}`);
  }
});

/**
 * Get shop inventory with expiring products
 */
exports.getShopExpiringProducts = onCall(async (request) => {
  const { shopId, daysUntilExpiry } = request.data;
  
  try {
    const expiringProducts = await getExpiringProductsForShop(shopId, daysUntilExpiry);
    
    return {
      success: true,
      expiringProducts: expiringProducts,
      count: expiringProducts.length
    };
    
  } catch (error) {
    logger.error("Error getting expiring products", { error: error.message });
    throw new Error(`Failed to get expiring products: ${error.message}`);
  }
});

/**
 * Shop staff management
 */
exports.addShopStaff = onCall(async (request) => {
  const { shopId, staffName, staffEmail, staffPhone, permissions, addedBy } = request.data;
  
  try {
    const staffId = `staff_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    
    const staffData = {
      id: staffId,
      shopId: shopId,
      name: staffName,
      email: staffEmail,
      phone: staffPhone,
      permissions: permissions, // ['add_products', 'mark_discounts', 'view_analytics']
      addedBy: addedBy,
      status: 'active',
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    };
    
    await admin.firestore().collection("shopStaff").doc(staffId).set(staffData);
    
    logger.info("Shop staff added successfully", { staffId, shopId, staffName });
    
    return { success: true, staffId: staffId };
    
  } catch (error) {
    logger.error("Error adding shop staff", { error: error.message });
    throw new Error(`Failed to add shop staff: ${error.message}`);
  }
});

/**
 * 6. AUTHENTICATION - Phone OTP + Google (optional for shop)
 */
exports.sendOTP = onCall(async (request) => {
  const { phoneNumber } = request.data;
  
  try {
    // Generate 6-digit OTP
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    
    // Store OTP in Firestore with expiry
    await admin.firestore().collection("otpCodes").doc(phoneNumber).set({
      code: otp,
      expiresAt: admin.firestore.FieldValue.serverTimestamp() + (5 * 60 * 1000), // 5 minutes
      attempts: 0
    });
    
    // Send OTP via SMS (integrate with SMS service)
    await sendSMS(phoneNumber, `Your EatSoon verification code is: ${otp}`);
    
    logger.info("OTP sent successfully", { phoneNumber });
    
    return { success: true, message: "OTP sent successfully" };
    
  } catch (error) {
    logger.error("Error sending OTP", { error: error.message });
    throw new Error(`Failed to send OTP: ${error.message}`);
  }
});

exports.verifyOTP = onCall(async (request) => {
  const { phoneNumber, otp } = request.data;
  
  try {
    const otpDoc = await admin.firestore().collection("otpCodes").doc(phoneNumber).get();
    
    if (!otpDoc.exists) {
      throw new Error("OTP not found or expired");
    }
    
    const otpData = otpDoc.data();
    
    if (otpData.attempts >= 3) {
      throw new Error("Too many attempts. Please request a new OTP.");
    }
    
    if (otpData.code !== otp) {
      await admin.firestore().collection("otpCodes").doc(phoneNumber).update({
        attempts: admin.firestore.FieldValue.increment(1)
      });
      throw new Error("Invalid OTP");
    }
    
    if (Date.now() > otpData.expiresAt) {
      throw new Error("OTP expired");
    }
    
    // Create or update user
    const userRef = admin.firestore().collection("users").doc(phoneNumber);
    await userRef.set({
      phoneNumber: phoneNumber,
      isVerified: true,
      lastLogin: admin.firestore.FieldValue.serverTimestamp(),
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });
    
    // Clean up OTP
    await admin.firestore().collection("otpCodes").doc(phoneNumber).delete();
    
    logger.info("OTP verified successfully", { phoneNumber });
    
    return { success: true, userId: phoneNumber };
    
  } catch (error) {
    logger.error("Error verifying OTP", { error: error.message });
    throw new Error(`Failed to verify OTP: ${error.message}`);
  }
});

/**
 * 7. YET-TO-EXPIRE PRODUCT DETECTION
 * When shop owners upload items, detect if they're close to expiry
 */
exports.checkExpiringItems = onDocumentCreated("shopItems/{itemId}", async (event) => {
  const itemData = event.data?.data();
  const itemId = event.params.itemId;
  
  if (!itemData) return;
  
  try {
    // Check if item is close to expiry (within 3 days)
    const isExpiringSoon = await checkIfItemExpiringSoon(itemData);
    
    if (isExpiringSoon) {
      // Add to reductions feed for users
      await addToReductionsFeed(itemData);
      
      // Notify nearby users
      await notifyNearbyUsers(itemData);
      
      // Generate revenue from commission
      await calculateCommission(itemData);
      
      logger.info("Expiring item detected and added to reductions", { itemId });
    }
    
  } catch (error) {
    logger.error("Error checking expiring items", { itemId, error: error.message });
  }
});

/**
 * REVENUE GENERATION FEATURES
 */

/**
 * Commission calculation for successful sales
 */
exports.calculateCommission = onCall(async (request) => {
  const { shopId, itemId, salePrice, customerId } = request.data;
  
  try {
    const commissionRate = 0.05; // 5% commission
    const commission = salePrice * commissionRate;
    
    // Record commission
    await admin.firestore().collection("commissions").add({
      shopId: shopId,
      itemId: itemId,
      customerId: customerId,
      salePrice: salePrice,
      commission: commission,
      commissionRate: commissionRate,
      status: 'pending',
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });
    
    // Update shop earnings
    await admin.firestore().collection("shops").doc(shopId).update({
      totalEarnings: admin.firestore.FieldValue.increment(commission),
      totalSales: admin.firestore.FieldValue.increment(1)
    });
    
    logger.info("Commission calculated", { shopId, commission });
    
    return { success: true, commission: commission };
    
  } catch (error) {
    logger.error("Error calculating commission", { error: error.message });
    throw new Error(`Failed to calculate commission: ${error.message}`);
  }
});

/**
 * Premium subscription features
 */
exports.upgradeToPremium = onCall(async (request) => {
  const { userId, subscriptionType, paymentMethod } = request.data;
  
  try {
    const subscriptionData = {
      userId: userId,
      type: subscriptionType, // 'monthly', 'yearly'
      status: 'active',
      startDate: admin.firestore.FieldValue.serverTimestamp(),
      features: getPremiumFeatures(subscriptionType),
      paymentMethod: paymentMethod
    };
    
    await admin.firestore().collection("subscriptions").doc(userId).set(subscriptionData);
    
    // Update user permissions
    await admin.firestore().collection("users").doc(userId).update({
      isPremium: true,
      subscriptionType: subscriptionType,
      premiumFeatures: getPremiumFeatures(subscriptionType)
    });
    
    logger.info("User upgraded to premium", { userId, subscriptionType });
    
    return { success: true, subscription: subscriptionData };
    
  } catch (error) {
    logger.error("Error upgrading to premium", { error: error.message });
    throw new Error(`Failed to upgrade to premium: ${error.message}`);
  }
});

/**
 * Shop analytics and insights
 */
exports.getShopAnalytics = onCall(async (request) => {
  const { shopId, timeRange } = request.data;
  
  try {
    const analytics = await generateShopAnalytics(shopId, timeRange);
    
    return {
      success: true,
      analytics: analytics
    };
    
  } catch (error) {
    logger.error("Error getting shop analytics", { error: error.message });
    throw new Error(`Failed to get analytics: ${error.message}`);
  }
});

/**
 * User engagement tracking
 */
exports.trackUserEngagement = onCall(async (request) => {
  const { userId, action, itemId, metadata } = request.data;
  
  try {
    await admin.firestore().collection("userEngagement").add({
      userId: userId,
      action: action, // 'view', 'like', 'share', 'purchase'
      itemId: itemId,
      metadata: metadata,
      timestamp: admin.firestore.FieldValue.serverTimestamp()
    });
    
    return { success: true };
    
  } catch (error) {
    logger.error("Error tracking engagement", { error: error.message });
    throw new Error(`Failed to track engagement: ${error.message}`);
  }
});

// Helper Functions

// MVP Helper Functions

async function triggerAWSProcessing(imageUrl, scanId) {
  try {
    // This would trigger AWS Lambda function
    // For now, simulate the process
    const mockText = "Tesco receipt with milk, bread, eggs, cheese";
    
    // Simulate AWS Lambda processing
    setTimeout(async () => {
      await admin.firestore().collection("receipt_scans").doc(scanId).update({
        rawText: mockText,
        confidence: 0.95,
        status: "ocr_completed",
        processedAt: admin.firestore.FieldValue.serverTimestamp()
      });
    }, 2000);
    
  } catch (error) {
    logger.error("Error triggering AWS processing", { error: error.message });
  }
}

async function parseProductNames(rawText) {
  // Parse products from raw text (Lifeng's function)
  const foodKeywords = [
    'milk', 'bread', 'eggs', 'cheese', 'yogurt', 'butter', 'chicken', 'beef', 'fish',
    'apple', 'banana', 'orange', 'lettuce', 'tomato', 'onion', 'carrot', 'potato',
    'rice', 'pasta', 'cereal', 'juice', 'soda', 'water', 'coffee', 'tea'
  ];
  
  const lines = rawText.split('\n');
  const products = [];
  
  lines.forEach(line => {
    const lowerLine = line.toLowerCase();
    const foundFoods = foodKeywords.filter(food => lowerLine.includes(food));
    
    if (foundFoods.length > 0) {
      products.push({
        name: line.trim(),
        category: categorizeFood(foundFoods[0]),
        price: extractPrice(line),
        quantity: extractQuantity(line)
      });
    }
  });
  
  return products;
}

async function predictProductExpiry(productName, category) {
  // Predict expiry for packaged goods
  const expiryDays = {
    dairy: 7,
    meat: 3,
    produce: 5,
    bakery: 3,
    beverages: 30,
    other: 7
  };
  
  const daysToAdd = expiryDays[category] || 7;
  const expiryDate = new Date();
  expiryDate.setDate(expiryDate.getDate() + daysToAdd);
  
  return expiryDate.toISOString().split('T')[0];
}

function isFreshItem(category) {
  // Fresh items require user confirmation
  const freshCategories = ['produce', 'meat', 'dairy'];
  return freshCategories.includes(category);
}

function calculateConfidence(productName, category) {
  // Calculate confidence based on product recognition
  const confidenceFactors = {
    hasPrice: /\$?\d+\.?\d*/.test(productName) ? 0.2 : 0,
    hasQuantity: /\d+\s*(kg|g|lb|oz|pcs|pieces?)/i.test(productName) ? 0.2 : 0,
    isCommonFood: /milk|bread|eggs|cheese|chicken|apple|banana/i.test(productName) ? 0.3 : 0,
    textLength: Math.min(productName.length / 20, 0.3)
  };
  
  return Math.min(Object.values(confidenceFactors).reduce((sum, val) => sum + val, 0), 1);
}

async function processReceiptWithAWS(imageUrl) {
  // This would integrate with AWS Textract
  // For now, return mock data
  return {
    text: "Sample receipt text with items and prices",
    confidence: 0.95
  };
}

async function parseReceiptDataWithExpiry(textractResult, shopName) {
  // Parse receipt text and extract items with exact expiry dates
  const items = await extractItemsFromReceipt(textractResult.text);
  
  // Get exact expiry dates for each item
  const itemsWithExpiry = await Promise.all(items.map(async (item) => {
    // Try to get exact expiry date from shop's POS system
    const exactExpiry = await getExactExpiryFromShop(shopName, item.name, item.barcode);
    
    if (exactExpiry) {
      return {
        ...item,
        predictedExpiry: exactExpiry.expiryDate,
        daysUntilExpiry: exactExpiry.daysUntilExpiry,
        status: exactExpiry.status,
        confidence: 0.95, // High confidence from POS
        source: 'pos'
      };
    } else {
      // Fallback to smart prediction
      const prediction = await smartCategoryPrediction(item.name, item.category, new Date());
      return {
        ...item,
        predictedExpiry: prediction.expiryDate,
        daysUntilExpiry: prediction.daysUntilExpiry,
        status: prediction.status,
        confidence: prediction.confidence,
        source: 'prediction'
      };
    }
  }));
  
  return {
    items: itemsWithExpiry,
    expiryPredictions: itemsWithExpiry.map(item => ({
      itemName: item.name,
      predictedExpiry: item.predictedExpiry,
      status: item.status,
      confidence: item.confidence,
      source: item.source
    })),
    confidence: calculateOverallConfidence(itemsWithExpiry)
  };
}

async function extractItemsFromReceipt(receiptText) {
  // Extract items from receipt text using AI
  const foodKeywords = [
    'milk', 'bread', 'eggs', 'cheese', 'yogurt', 'butter', 'chicken', 'beef', 'fish',
    'apple', 'banana', 'orange', 'lettuce', 'tomato', 'onion', 'carrot', 'potato',
    'rice', 'pasta', 'cereal', 'juice', 'soda', 'water', 'coffee', 'tea',
    'organic', 'fresh', 'frozen', 'dairy', 'meat', 'produce', 'bakery'
  ];
  
  const lines = receiptText.split('\n');
  const items = [];
  
  lines.forEach(line => {
    const lowerLine = line.toLowerCase();
    const foundFoods = foodKeywords.filter(food => lowerLine.includes(food));
    
    if (foundFoods.length > 0) {
      items.push({
        name: line.trim(),
        category: categorizeFood(foundFoods[0]),
        price: extractPrice(line),
        quantity: extractQuantity(line),
        barcode: extractBarcode(line) // If available
      });
    }
  });
  
  return items;
}

async function getExactExpiryFromShop(shopName, itemName, barcode) {
  try {
    // This would integrate with shop's POS system
    // For now, return mock data for demonstration
    if (shopName && itemName) {
      // Simulate getting exact expiry from shop's system
      const mockExpiry = new Date();
      mockExpiry.setDate(mockExpiry.getDate() + Math.floor(Math.random() * 7) + 1);
      
      return {
        expiryDate: mockExpiry.toISOString().split('T')[0],
        daysUntilExpiry: Math.ceil((mockExpiry - new Date()) / (24 * 60 * 60 * 1000)),
        status: getExpiryStatus(mockExpiry.toISOString().split('T')[0]),
        source: 'pos'
      };
    }
    
    return null;
    
  } catch (error) {
    logger.error("Error getting exact expiry from shop", { error: error.message });
    return null;
  }
}

async function setupExpiryAlerts(userId, items) {
  try {
    // Set up individual alerts for each item
    for (const item of items) {
      const daysUntilExpiry = item.daysUntilExpiry;
      
      if (daysUntilExpiry <= 3) {
        // Set up immediate alert for items expiring soon
        await admin.firestore().collection("userAlerts").add({
          userId: userId,
          itemName: item.name,
          expiryDate: item.predictedExpiry,
          daysUntilExpiry: daysUntilExpiry,
          status: item.status,
          alertType: 'expiry_warning',
          scheduledFor: admin.firestore.FieldValue.serverTimestamp(),
          createdAt: admin.firestore.FieldValue.serverTimestamp()
        });
      }
    }
    
    logger.info("Expiry alerts set up", { userId, itemsCount: items.length });
    
  } catch (error) {
    logger.error("Error setting up expiry alerts", { error: error.message });
  }
}

function extractBarcode(line) {
  // Extract barcode if present in receipt line
  const barcodeMatch = line.match(/\b\d{8,13}\b/);
  return barcodeMatch ? barcodeMatch[0] : null;
}

// Vendor Bill Processing Functions

async function processVendorBill(billImageUrl, vendorName) {
  try {
    // Process vendor bill with AI (similar to receipt processing)
    const textractResult = await processReceiptWithAWS(billImageUrl);
    
    // Extract products from vendor bill
    const products = await extractProductsFromVendorBill(textractResult.text, vendorName);
    
    return {
      products: products,
      vendorName: vendorName,
      confidence: 0.90
    };
    
  } catch (error) {
    logger.error("Error processing vendor bill", { error: error.message });
    throw new Error(`Failed to process vendor bill: ${error.message}`);
  }
}

async function extractProductsFromVendorBill(billText, vendorName) {
  // Extract products from vendor bill based on vendor
  const vendorProducts = {
    'Cadbury': ['chocolate', 'dairy milk', 'flake', 'twirl', 'crunchie', 'wispa'],
    'Nestle': ['kit kat', 'aero', 'smarties', 'lion', 'quality street', 'after eight'],
    'Hovis': ['bread', 'loaf', 'wholemeal', 'white bread', 'brown bread', 'seeded'],
    'Tesco': ['milk', 'bread', 'eggs', 'cheese', 'yogurt', 'butter'],
    'Sainsbury': ['milk', 'bread', 'eggs', 'cheese', 'yogurt', 'butter']
  };
  
  const vendorKeywords = vendorProducts[vendorName] || [];
  const lines = billText.split('\n');
  const products = [];
  
  lines.forEach(line => {
    const lowerLine = line.toLowerCase();
    const foundProducts = vendorKeywords.filter(product => lowerLine.includes(product));
    
    if (foundProducts.length > 0) {
      products.push({
        name: line.trim(),
        vendor: vendorName,
        category: categorizeVendorProduct(foundProducts[0], vendorName),
        quantity: extractQuantity(line),
        price: extractPrice(line),
        barcode: extractBarcode(line),
        purchaseDate: new Date().toISOString().split('T')[0]
      });
    }
  });
  
  return products;
}

function categorizeVendorProduct(productName, vendorName) {
  const categories = {
    'Cadbury': 'confectionery',
    'Nestle': 'confectionery',
    'Hovis': 'bakery',
    'Tesco': 'grocery',
    'Sainsbury': 'grocery'
  };
  
  return categories[vendorName] || 'grocery';
}

async function addProductsToShopInventory(shopId, products) {
  try {
    const batch = admin.firestore().batch();
    
    products.forEach(product => {
      const productId = `product_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
      const inventoryRef = admin.firestore().collection("shopInventory").doc(productId);
      
      // Calculate expiry date based on product type and vendor
      const expiryDate = calculateVendorProductExpiry(product, product.vendor);
      
      batch.set(inventoryRef, {
        id: productId,
        shopId: shopId,
        productName: product.name,
        vendor: product.vendor,
        category: product.category,
        quantity: product.quantity,
        price: product.price,
        barcode: product.barcode,
        purchaseDate: product.purchaseDate,
        predictedExpiry: expiryDate,
        daysUntilExpiry: Math.ceil((new Date(expiryDate) - new Date()) / (24 * 60 * 60 * 1000)),
        status: 'active',
        markedForDiscount: false,
        addedAt: admin.firestore.FieldValue.serverTimestamp()
      });
    });
    
    await batch.commit();
    logger.info("Products added to shop inventory", { shopId, productsCount: products.length });
    
  } catch (error) {
    logger.error("Error adding products to shop inventory", { error: error.message });
    throw new Error(`Failed to add products to shop inventory: ${error.message}`);
  }
}

function calculateVendorProductExpiry(product, vendorName) {
  // Calculate expiry based on vendor and product type
  const vendorExpiryDays = {
    'Cadbury': 365, // Chocolate lasts long
    'Nestle': 365,  // Confectionery lasts long
    'Hovis': 3,     // Bread expires quickly
    'Tesco': 7,     // Grocery items
    'Sainsbury': 7  // Grocery items
  };
  
  const daysToAdd = vendorExpiryDays[vendorName] || 7;
  const expiryDate = new Date();
  expiryDate.setDate(expiryDate.getDate() + daysToAdd);
  
  return expiryDate.toISOString().split('T')[0];
}

async function setupShopExpiryAlerts(shopId, products) {
  try {
    // Set up alerts for products expiring within 3 days
    const expiringProducts = products.filter(product => {
      const daysUntilExpiry = Math.ceil((new Date(product.predictedExpiry) - new Date()) / (24 * 60 * 60 * 1000));
      return daysUntilExpiry <= 3;
    });
    
    for (const product of expiringProducts) {
      await admin.firestore().collection("shopAlerts").add({
        shopId: shopId,
        productName: product.name,
        vendor: product.vendor,
        expiryDate: product.predictedExpiry,
        daysUntilExpiry: Math.ceil((new Date(product.predictedExpiry) - new Date()) / (24 * 60 * 60 * 1000)),
        alertType: 'expiry_warning',
        status: 'active',
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });
    }
    
    logger.info("Shop expiry alerts set up", { shopId, alertsCount: expiringProducts.length });
    
  } catch (error) {
    logger.error("Error setting up shop expiry alerts", { error: error.message });
  }
}

async function getExpiringProductsForShop(shopId, daysUntilExpiry) {
  try {
    const targetDate = new Date();
    targetDate.setDate(targetDate.getDate() + daysUntilExpiry);
    
    const snapshot = await admin.firestore()
      .collection("shopInventory")
      .where("shopId", "==", shopId)
      .where("predictedExpiry", "<=", targetDate.toISOString().split('T')[0])
      .get();
    
    const expiringProducts = snapshot.docs.map(doc => doc.data());
    
    return expiringProducts;
    
  } catch (error) {
    logger.error("Error getting expiring products for shop", { error: error.message });
    return [];
  }
}

function calculateDiscountPrice(productId, discountPercentage) {
  // This would get the original price and calculate discount
  // For now, return mock calculation
  return 0; // Would be calculated based on product price
}

async function notifyNearbyUsersAboutDiscount(shopId, productId) {
  try {
    // Get product details
    const productDoc = await admin.firestore().collection("shopInventory").doc(productId).get();
    const product = productDoc.data();
    
    if (product) {
      // Add to reductions feed
      await admin.firestore().collection("reductions").add({
        shopId: shopId,
        productId: productId,
        productName: product.productName,
        vendor: product.vendor,
        category: product.category,
        originalPrice: product.price,
        discountPrice: product.discountPrice,
        discountPercentage: product.discountPercentage,
        imageUrl: product.imageUrl,
        quantity: product.quantity,
        status: "active",
        addedAt: admin.firestore.FieldValue.serverTimestamp()
      });
      
      logger.info("Product added to reductions feed", { shopId, productId });
    }
    
  } catch (error) {
    logger.error("Error notifying users about discount", { error: error.message });
  }
}

// Helper Functions for Realistic Expiry Prediction

async function getExpiryFromBarcode(barcode, purchaseDate) {
  try {
    const productDoc = await admin.firestore()
      .collection("productDatabase")
      .where("barcode", "==", barcode)
      .limit(1)
      .get();
    
    if (productDoc.empty) {
      return null;
    }
    
    const product = productDoc.docs[0].data();
    const expiryDate = calculateExactExpiry(product.productionDate, product.shelfLife);
    
    return {
      expiryDate: expiryDate,
      daysUntilExpiry: Math.ceil((new Date(expiryDate) - new Date()) / (24 * 60 * 60 * 1000)),
      status: getExpiryStatus(expiryDate),
      confidence: 0.95,
      source: 'barcode',
      actualExpiryDate: expiryDate
    };
    
  } catch (error) {
    logger.error("Error getting expiry from barcode", { error: error.message });
    return null;
  }
}

async function getExpiryFromImage(productImage, itemName) {
  try {
    // Use AWS Rekognition to analyze product image for expiry date
    // This would look for printed expiry dates on packaging
    const imageAnalysis = await analyzeProductImage(productImage);
    
    if (imageAnalysis.expiryDate) {
      return {
        expiryDate: imageAnalysis.expiryDate,
        daysUntilExpiry: Math.ceil((new Date(imageAnalysis.expiryDate) - new Date()) / (24 * 60 * 60 * 1000)),
        status: getExpiryStatus(imageAnalysis.expiryDate),
        confidence: 0.85,
        source: 'image',
        actualExpiryDate: imageAnalysis.expiryDate
      };
    }
    
    return null;
    
  } catch (error) {
    logger.error("Error getting expiry from image", { error: error.message });
    return null;
  }
}

async function smartCategoryPrediction(itemName, category, purchaseDate) {
  // Enhanced category-based prediction with brand and product type consideration
  const smartExpiryDays = {
    dairy: {
      milk: 7,
      cheese: 14,
      yogurt: 10,
      butter: 30,
      cream: 5
    },
    meat: {
      chicken: 3,
      beef: 3,
      fish: 2,
      pork: 3,
      lamb: 3
    },
    produce: {
      leafy_greens: 3,
      root_vegetables: 14,
      fruits: 7,
      herbs: 5
    },
    bakery: {
      bread: 3,
      pastries: 2,
      cakes: 5
    },
    beverages: {
      juice: 7,
      soda: 365,
      water: 730,
      alcohol: 1095
    }
  };
  
  // Try to match specific product type
  const categoryData = smartExpiryDays[category] || {};
  let daysToAdd = 7; // default
  
  for (const [productType, shelfLife] of Object.entries(categoryData)) {
    if (itemName.toLowerCase().includes(productType)) {
      daysToAdd = shelfLife;
      break;
    }
  }
  
  const expiryDate = new Date(purchaseDate.getTime() + (daysToAdd * 24 * 60 * 60 * 1000));
  const daysUntilExpiry = Math.ceil((expiryDate - new Date()) / (24 * 60 * 60 * 1000));
  
  return {
    expiryDate: expiryDate.toISOString().split('T')[0],
    daysUntilExpiry: daysUntilExpiry,
    status: getExpiryStatus(expiryDate),
    confidence: 0.70, // Lower confidence for category-based
    source: 'category'
  };
}

async function getProductFromBarcode(barcode) {
  try {
    const productDoc = await admin.firestore()
      .collection("productDatabase")
      .where("barcode", "==", barcode)
      .limit(1)
      .get();
    
    if (productDoc.empty) {
      return null;
    }
    
    return productDoc.docs[0].data();
    
  } catch (error) {
    logger.error("Error getting product from barcode", { error: error.message });
    return null;
  }
}

function calculateExactExpiry(productionDate, shelfLife) {
  const production = new Date(productionDate);
  const expiry = new Date(production.getTime() + (shelfLife * 24 * 60 * 60 * 1000));
  return expiry.toISOString().split('T')[0];
}

function getExpiryStatus(expiryDate) {
  const today = new Date();
  const expiry = new Date(expiryDate);
  const daysUntilExpiry = Math.ceil((expiry - today) / (24 * 60 * 60 * 1000));
  
  if (daysUntilExpiry <= 0) return "red"; // Expired
  if (daysUntilExpiry <= 1) return "red"; // Expires today
  if (daysUntilExpiry <= 3) return "orange"; // Expires in 1-3 days
  return "green"; // Good for 4+ days
}

async function analyzeProductImage(imageUrl) {
  // This would integrate with AWS Rekognition to find expiry dates on packaging
  // For now, return mock data
  return {
    expiryDate: null,
    confidence: 0.0
  };
}

async function queryPOSSystem(shopId, barcode, itemName) {
  // This would integrate with shop's POS system
  // For now, return mock data
  return {
    expiryDate: null,
    itemName: itemName,
    shopId: shopId
  };
}

// Revenue Generation Helper Functions

function getPremiumFeatures(subscriptionType) {
  const features = {
    monthly: [
      'unlimited_receipt_scans',
      'advanced_expiry_predictions',
      'priority_notifications',
      'detailed_analytics',
      'ad_free_experience'
    ],
    yearly: [
      'unlimited_receipt_scans',
      'advanced_expiry_predictions',
      'priority_notifications',
      'detailed_analytics',
      'ad_free_experience',
      'exclusive_deals',
      'shop_partnership_benefits',
      'early_access_features'
    ]
  };
  
  return features[subscriptionType] || [];
}

async function calculateCommission(itemData) {
  try {
    const commissionRate = 0.05; // 5% commission
    const commission = itemData.discountPrice * commissionRate;
    
    await admin.firestore().collection("commissions").add({
      shopId: itemData.shopId,
      itemId: itemData.id,
      itemName: itemData.itemName,
      salePrice: itemData.discountPrice,
      commission: commission,
      commissionRate: commissionRate,
      status: 'pending',
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });
    
    logger.info("Commission calculated for item", { itemId: itemData.id, commission });
    
  } catch (error) {
    logger.error("Error calculating commission", { error: error.message });
  }
}

async function generateShopAnalytics(shopId, timeRange) {
  try {
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - timeRange);
    
    // Get shop items
    const itemsSnapshot = await admin.firestore()
      .collection("shopItems")
      .where("shopId", "==", shopId)
      .where("createdAt", ">=", startDate)
      .get();
    
    // Get reductions
    const reductionsSnapshot = await admin.firestore()
      .collection("reductions")
      .where("shopId", "==", shopId)
      .where("addedAt", ">=", startDate)
      .get();
    
    // Get commissions
    const commissionsSnapshot = await admin.firestore()
      .collection("commissions")
      .where("shopId", "==", shopId)
      .where("createdAt", ">=", startDate)
      .get();
    
    const analytics = {
      totalItems: itemsSnapshot.size,
      totalReductions: reductionsSnapshot.size,
      totalCommissions: commissionsSnapshot.docs.reduce((sum, doc) => sum + doc.data().commission, 0),
      totalSales: commissionsSnapshot.size,
      averageCommission: commissionsSnapshot.size > 0 ? 
        commissionsSnapshot.docs.reduce((sum, doc) => sum + doc.data().commission, 0) / commissionsSnapshot.size : 0,
      topCategories: getTopCategories(itemsSnapshot.docs),
      engagementRate: calculateEngagementRate(reductionsSnapshot.docs)
    };
    
    return analytics;
    
  } catch (error) {
    logger.error("Error generating shop analytics", { error: error.message });
    return null;
  }
}

function getTopCategories(items) {
  const categoryCount = {};
  items.forEach(item => {
    const category = item.data().category;
    categoryCount[category] = (categoryCount[category] || 0) + 1;
  });
  
  return Object.entries(categoryCount)
    .sort(([,a], [,b]) => b - a)
    .slice(0, 5)
    .map(([category, count]) => ({ category, count }));
}

function calculateEngagementRate(reductions) {
  // This would calculate based on views, likes, shares
  // For now, return mock data
  return 0.75; // 75% engagement rate
}

// Drawback Fixes and Improvements

/**
 * Data validation and error handling
 */
function validateReceiptData(receiptData) {
  const errors = [];
  
  if (!receiptData.items || receiptData.items.length === 0) {
    errors.push("No items found in receipt");
  }
  
  if (receiptData.confidence < 0.5) {
    errors.push("Low confidence in receipt processing");
  }
  
  return {
    isValid: errors.length === 0,
    errors: errors
  };
}

/**
 * Rate limiting for API calls
 */
const rateLimits = new Map();

function checkRateLimit(userId, action) {
  const key = `${userId}_${action}`;
  const now = Date.now();
  const windowMs = 60000; // 1 minute
  const maxRequests = 10; // 10 requests per minute
  
  if (!rateLimits.has(key)) {
    rateLimits.set(key, []);
  }
  
  const requests = rateLimits.get(key);
  const recentRequests = requests.filter(time => now - time < windowMs);
  
  if (recentRequests.length >= maxRequests) {
    return false; // Rate limit exceeded
  }
  
  recentRequests.push(now);
  rateLimits.set(key, recentRequests);
  return true;
}

/**
 * Cache frequently accessed data
 */
const cache = new Map();

async function getCachedProduct(barcode) {
  if (cache.has(barcode)) {
    return cache.get(barcode);
  }
  
  const product = await getProductFromBarcode(barcode);
  if (product) {
    cache.set(barcode, product);
    // Cache for 1 hour
    setTimeout(() => cache.delete(barcode), 3600000);
  }
  
  return product;
}

/**
 * Backup and recovery
 */
async function backupUserData(userId) {
  try {
    const userData = await admin.firestore().collection("users").doc(userId).get();
    const inventoryData = await admin.firestore()
      .collection("userInventory")
      .where("userId", "==", userId)
      .get();
    
    const backup = {
      userId: userId,
      userData: userData.data(),
      inventory: inventoryData.docs.map(doc => doc.data()),
      backupDate: admin.firestore.FieldValue.serverTimestamp()
    };
    
    await admin.firestore().collection("userBackups").doc(userId).set(backup);
    
    logger.info("User data backed up", { userId });
    
  } catch (error) {
    logger.error("Error backing up user data", { userId, error: error.message });
  }
}

/**
 * Performance monitoring
 */
function logPerformanceMetrics(functionName, startTime, endTime, success) {
  const duration = endTime - startTime;
  
  logger.info("Performance metrics", {
    function: functionName,
    duration: duration,
    success: success,
    timestamp: new Date().toISOString()
  });
  
  // Alert if function takes too long
  if (duration > 30000) { // 30 seconds
    logger.warn("Slow function execution", {
      function: functionName,
      duration: duration
    });
  }
}

async function addItemsToUserInventory(userId, items) {
  const batch = admin.firestore().batch();
  
  items.forEach(item => {
    const inventoryRef = admin.firestore().collection("userInventory").doc(`${userId}_${Date.now()}`);
    batch.set(inventoryRef, {
      userId: userId,
      ...item,
      addedAt: admin.firestore.FieldValue.serverTimestamp()
    });
  });
  
  await batch.commit();
}

async function getUsersWithExpiringItems() {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  
  const snapshot = await admin.firestore()
    .collection("userInventory")
    .where("predictedExpiry", "<=", tomorrow.toISOString().split('T')[0])
    .get();
  
  const userIds = new Set();
  snapshot.forEach(doc => {
    userIds.add(doc.data().userId);
  });
  
  return Array.from(userIds);
}

async function sendExpiryNotification(userId) {
  // Get user's expiring items
  const snapshot = await admin.firestore()
    .collection("userInventory")
    .where("userId", "==", userId)
    .where("predictedExpiry", "<=", new Date().toISOString().split('T')[0])
    .get();
  
  if (snapshot.empty) return;
  
  const expiringItems = snapshot.docs.map(doc => doc.data());
  
  // Send push notification
  await admin.messaging().send({
    token: userId, // This would be the FCM token
    notification: {
      title: "Items Expiring Soon!",
      body: `You have ${expiringItems.length} items expiring today. Check your inventory!`
    }
  });
}

async function sendSMS(phoneNumber, message) {
  // Integrate with SMS service (Twilio, AWS SNS, etc.)
  console.log(`SMS to ${phoneNumber}: ${message}`);
}

async function predictShopItemExpiry(itemName, category) {
  const expiryDays = {
    dairy: 7,
    meat: 3,
    produce: 5,
    bakery: 3,
    beverages: 30,
    other: 7
  };
  
  const daysToAdd = expiryDays[category] || 7;
  const expiryDate = new Date();
  expiryDate.setDate(expiryDate.getDate() + daysToAdd);
  
  return expiryDate.toISOString().split('T')[0];
}

async function checkIfItemExpiringSoon(itemData) {
  const today = new Date();
  const itemExpiry = new Date(itemData.predictedExpiry);
  const daysUntilExpiry = Math.ceil((itemExpiry - today) / (24 * 60 * 60 * 1000));
  
  return daysUntilExpiry <= 3; // Within 3 days
}

async function addToReductionsFeed(itemData) {
  await admin.firestore().collection("reductions").add({
    itemId: itemData.id,
    shopId: itemData.shopId,
    itemName: itemData.itemName,
    category: itemData.category,
    originalPrice: itemData.originalPrice,
    discountPrice: itemData.discountPrice,
    discountPercentage: itemData.discountPercentage,
    imageUrl: itemData.imageUrl,
    quantity: itemData.quantity,
    status: "active",
    addedAt: admin.firestore.FieldValue.serverTimestamp()
  });
}

async function notifyNearbyUsers(itemData) {
  // Get users within 10km of the shop
  // This would require geolocation data
  console.log(`Notifying nearby users about expiring item: ${itemData.itemName}`);
}
