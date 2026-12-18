package com.intellireturn.rma.service;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.EncodeHintType;
import com.google.zxing.common.BitMatrix;
import com.google.zxing.qrcode.QRCodeWriter;
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel;
import com.intellireturn.rma.domain.RmaModels.OrderItemRecord;
import com.intellireturn.rma.domain.RmaModels.OrderRecord;
import com.intellireturn.rma.domain.RmaModels.RmaRecord;
import com.intellireturn.rma.domain.RmaModels.UserRecord;
import com.lowagie.text.Document;
import com.lowagie.text.PageSize;
import com.lowagie.text.pdf.BaseFont;
import com.lowagie.text.pdf.PdfContentByte;
import com.lowagie.text.pdf.PdfWriter;
import java.awt.Color;
import java.io.ByteArrayOutputStream;
import java.util.Map;
import org.springframework.stereotype.Service;

@Service
public class PdfSlipService {

  public byte[] generateRmaPackingSlipPdf(RmaRecord rma) {
    try (ByteArrayOutputStream out = new ByteArrayOutputStream()) {
      Document document = new Document(PageSize.A4);
      PdfWriter writer = PdfWriter.getInstance(document, out);
      document.open();

      PdfContentByte cb = writer.getDirectContent();
      BaseFont regular = BaseFont.createFont(BaseFont.HELVETICA, BaseFont.WINANSI, BaseFont.NOT_EMBEDDED);
      BaseFont bold = BaseFont.createFont(BaseFont.HELVETICA_BOLD, BaseFont.WINANSI, BaseFont.NOT_EMBEDDED);

      // Header band
      cb.saveState();
      cb.setColorFill(new Color(15, 23, 41));
      cb.rectangle(40, 760, 515, 54);
      cb.fill();
      cb.setColorFill(new Color(250, 204, 21));
      cb.rectangle(40, 756, 515, 4);
      cb.fill();
      cb.restoreState();

      cb.beginText();
      cb.setFontAndSize(bold, 17);
      cb.setColorFill(Color.WHITE);
      cb.setTextMatrix(54, 786);
      cb.showText("IntelliReturn Enterprise RMA Packing Slip");
      cb.setFontAndSize(regular, 10);
      cb.setTextMatrix(54, 770);
      cb.showText("Authorized Reverse Logistics Dock Label  |  Java Spring Boot Operations");
      cb.endText();

      // ZXing Scannable QR Code
      BitMatrix matrix = new QRCodeWriter().encode(
          rma.rmaCode,
          BarcodeFormat.QR_CODE,
          24,
          24,
          Map.of(EncodeHintType.ERROR_CORRECTION, ErrorCorrectionLevel.M, EncodeHintType.MARGIN, 1)
      );
      float targetSize = 92f;
      float cellW = targetSize / matrix.getWidth();
      float cellH = targetSize / matrix.getHeight();
      float originX = 448f;
      float originY = 648f;
      cb.saveState();
      cb.setColorFill(new Color(15, 23, 41));
      for (int y = 0; y < matrix.getHeight(); y++) {
        for (int x = 0; x < matrix.getWidth(); x++) {
          if (matrix.get(x, y)) {
            cb.rectangle(originX + x * cellW, originY + (matrix.getHeight() - 1 - y) * cellH, cellW, cellH);
          }
        }
      }
      cb.fill();
      cb.restoreState();

      cb.beginText();
      cb.setColorFill(new Color(15, 23, 41));
      cb.setFontAndSize(bold, 11);
      cb.setTextMatrix(54, 726);
      cb.showText("RMA AUTHORIZATION CODE: " + rma.rmaCode);

      cb.setFontAndSize(regular, 10);
      cb.setTextMatrix(54, 708);
      cb.showText("Carrier Tracking: " + (rma.trackingNumber != null ? rma.trackingNumber : "N/A"));
      cb.setTextMatrix(54, 692);
      cb.showText("Status: " + rma.status + "   |   Resolution: " + rma.resolutionType);
      cb.setTextMatrix(54, 676);
      cb.showText("Order Number: " + rma.orderNumber + "   |   Customer: " + rma.customerName);

      cb.setFontAndSize(bold, 11);
      cb.setTextMatrix(54, 636);
      cb.showText("RETURN ITEM DETAILS");
      cb.setFontAndSize(regular, 10);
      cb.setTextMatrix(54, 618);
      cb.showText("Product: " + rma.productName + (rma.variantName != null ? " (" + rma.variantName + ")" : ""));
      cb.setTextMatrix(54, 602);
      cb.showText("SKU: " + rma.sku + "   |   Qty: " + rma.quantity + "   |   Reason: " + rma.reasonCode);
      cb.setTextMatrix(54, 586);
      cb.showText("Refund: Rs. " + RmaEngineService.formatInr(rma.refundAmount)
          + "   |   Restocking Fee: Rs. " + RmaEngineService.formatInr(rma.restockingFee));

      if (rma.exchangeVariant != null && !rma.exchangeVariant.isBlank()) {
        cb.setTextMatrix(54, 570);
        cb.showText("Instant Exchange Target Variant: " + rma.exchangeVariant);
      }

      cb.setFontAndSize(bold, 10);
      cb.setTextMatrix(54, 536);
      cb.showText("AI TRIAGE SUMMARY");
      cb.setFontAndSize(regular, 9);
      String summary = rma.aiReasoningSummary == null ? "" : rma.aiReasoningSummary;
      int pos = 0;
      float summaryY = 520f;
      for (int line = 0; line < 4 && pos < summary.length(); line++) {
        int end = Math.min(pos + 92, summary.length());
        cb.setTextMatrix(54, summaryY);
        cb.showText(summary.substring(pos, end));
        pos = end;
        summaryY -= 14f;
      }
      cb.setTextMatrix(54, Math.min(472f, summaryY - 10f));
      cb.showText("Place this slip inside your parcel. Scan QR code at Whitefield Gate 4B Receiving Dock.");
      cb.endText();

      document.close();
      writer.close();
      return out.toByteArray();
    } catch (Exception ex) {
      throw new IllegalStateException("Failed generating QR PDF packing slip: " + ex.getMessage(), ex);
    }
  }

  public byte[] generateGstTaxInvoicePdf(OrderRecord order, UserRecord customer) {
    try (ByteArrayOutputStream out = new ByteArrayOutputStream()) {
      Document document = new Document(PageSize.A4);
      PdfWriter writer = PdfWriter.getInstance(document, out);
      document.open();

      PdfContentByte cb = writer.getDirectContent();
      BaseFont regular = BaseFont.createFont(BaseFont.HELVETICA, BaseFont.WINANSI, BaseFont.NOT_EMBEDDED);
      BaseFont bold = BaseFont.createFont(BaseFont.HELVETICA_BOLD, BaseFont.WINANSI, BaseFont.NOT_EMBEDDED);

      // Header Banner
      cb.saveState();
      cb.setColorFill(new Color(15, 23, 41));
      cb.rectangle(40, 760, 515, 56);
      cb.fill();
      cb.setColorFill(new Color(250, 204, 21));
      cb.rectangle(40, 756, 515, 4);
      cb.fill();
      cb.restoreState();

      cb.beginText();
      cb.setFontAndSize(bold, 16);
      cb.setColorFill(Color.WHITE);
      cb.setTextMatrix(54, 788);
      cb.showText("TAX INVOICE  |  IntelliReturn Retail Pvt. Ltd.");
      cb.setFontAndSize(regular, 9.5f);
      cb.setTextMatrix(54, 771);
      cb.showText("Original for Recipient  ·  GSTIN: 29AABCI1234F1Z5  ·  Whitefield Logistics Park, Bengaluru 560066");
      cb.endText();

      // Order Verification QR Code
      BitMatrix matrix = new QRCodeWriter().encode(
          order.orderNumber,
          BarcodeFormat.QR_CODE,
          24,
          24,
          Map.of(EncodeHintType.ERROR_CORRECTION, ErrorCorrectionLevel.M, EncodeHintType.MARGIN, 1)
      );
      float targetSize = 76f;
      float cellW = targetSize / matrix.getWidth();
      float cellH = targetSize / matrix.getHeight();
      float originX = 468f;
      float originY = 666f;
      cb.saveState();
      cb.setColorFill(new Color(15, 23, 41));
      for (int y = 0; y < matrix.getHeight(); y++) {
        for (int x = 0; x < matrix.getWidth(); x++) {
          if (matrix.get(x, y)) {
            cb.rectangle(originX + x * cellW, originY + (matrix.getHeight() - 1 - y) * cellH, cellW, cellH);
          }
        }
      }
      cb.fill();
      cb.restoreState();

      // Invoice & Billing Metadata
      cb.beginText();
      cb.setColorFill(new Color(15, 23, 41));
      cb.setFontAndSize(bold, 11);
      cb.setTextMatrix(54, 732);
      cb.showText("Invoice No: INV-" + order.orderNumber);
      cb.setFontAndSize(regular, 9.5f);
      cb.setTextMatrix(54, 716);
      cb.showText("Order Number: " + order.orderNumber + "   |   Date: " + order.deliveredDate + "   |   Status: " + (order.status != null ? order.status : "DELIVERED"));
      cb.setTextMatrix(54, 700);
      cb.showText("Payment: " + (order.paymentMethod != null ? order.paymentMethod : "Online Payment")
          + (order.emiPlan != null ? " (" + order.emiPlan + ")" : ""));
      cb.setTextMatrix(54, 684);
      String custName = customer != null && customer.fullName != null ? customer.fullName : "IntelliReturn Customer";
      String custEmail = customer != null && customer.email != null ? customer.email : "";
      cb.showText("Billed To: " + custName + (custEmail.isBlank() ? "" : " (" + custEmail + ")"));
      cb.setTextMatrix(54, 668);
      String addr = order.deliveryAddress != null && !order.deliveryAddress.isBlank()
          ? order.deliveryAddress
          : "Flat 208, Whitefield Main Rd, Bengaluru 560066";
      cb.showText("Ship To: " + (addr.length() > 78 ? addr.substring(0, 78) + "..." : addr));
      cb.endText();

      // Table Header
      float tableTop = 636f;
      drawInvoiceTableHeader(cb, regular, bold, tableTop);

      float rowY = tableTop - 22f;
      double totalTaxable = 0.0;
      double totalGst = 0.0;
      double promoDisc = order.promoDiscount != null ? Math.max(0.0, order.promoDiscount) : 0.0;
      double grossOrderTotal = order.totalAmount > 0 ? order.totalAmount : 1.0;

      for (OrderItemRecord item : order.orderItems) {
        if (rowY < 160f) {
          document.newPage();
          float nextTop = 780f;
          drawInvoiceTableHeader(cb, regular, bold, nextTop);
          rowY = nextTop - 22f;
        }
        double lineGross = item.unitPrice * item.quantityPurchased;
        double lineDiscount = promoDisc > 0 ? RmaEngineService.round2(promoDisc * (lineGross / grossOrderTotal)) : 0.0;
        double lineNetGross = Math.max(0.0, RmaEngineService.round2(lineGross - lineDiscount));
        double taxable = RmaEngineService.round2(lineNetGross / 1.18);
        double gst = RmaEngineService.round2(lineNetGross - taxable);
        double halfGst = RmaEngineService.round2(gst / 2.0);
        totalTaxable = RmaEngineService.round2(totalTaxable + taxable);
        totalGst = RmaEngineService.round2(totalGst + gst);

        String title = item.productName.length() > 36 ? item.productName.substring(0, 36) + "..." : item.productName;
        cb.beginText();
        cb.setColorFill(new Color(15, 23, 41));
        cb.setFontAndSize(bold, 9);
        cb.setTextMatrix(48, rowY);
        cb.showText(title);
        cb.setFontAndSize(regular, 8);
        cb.setColorFill(new Color(100, 116, 139));
        cb.setTextMatrix(48, rowY - 11);
        cb.showText("SKU: " + item.sku + (item.variantName != null ? "  ·  " + item.variantName : ""));

        cb.setColorFill(new Color(15, 23, 41));
        cb.setFontAndSize(regular, 9);
        cb.setTextMatrix(278, rowY - 3);
        cb.showText(String.valueOf(item.quantityPurchased));
        cb.setTextMatrix(312, rowY - 3);
        cb.showText("Rs." + RmaEngineService.formatInr(taxable));
        cb.setTextMatrix(376, rowY - 3);
        cb.showText("Rs." + RmaEngineService.formatInr(halfGst));
        cb.setTextMatrix(436, rowY - 3);
        cb.showText("Rs." + RmaEngineService.formatInr(halfGst));
        cb.setFontAndSize(bold, 9);
        cb.setTextMatrix(494, rowY - 3);
        cb.showText("Rs." + RmaEngineService.formatInr(lineNetGross));
        cb.endText();

        cb.saveState();
        cb.setColorStroke(new Color(226, 232, 240));
        cb.moveTo(40, rowY - 19);
        cb.lineTo(555, rowY - 19);
        cb.stroke();
        cb.restoreState();

        rowY -= 32f;
      }

      if (rowY < 160f) {
        document.newPage();
        rowY = 740f;
      }

      // Totals Summary Box
      float sumY = Math.max(150f, rowY - 12f);
      cb.saveState();
      cb.setColorFill(new Color(248, 250, 252));
      cb.rectangle(310, sumY - 82, 245, 96);
      cb.fill();
      cb.restoreState();

      cb.beginText();
      cb.setColorFill(new Color(15, 23, 41));
      cb.setFontAndSize(regular, 9);
      cb.setTextMatrix(322, sumY);
      cb.showText("Taxable Value + 18% GST:");
      cb.setTextMatrix(472, sumY);
      cb.showText("Rs." + RmaEngineService.formatInr(order.totalAmount));

      cb.setTextMatrix(322, sumY - 16);
      cb.showText("Promo Discount" + (order.promoCode != null ? " (" + order.promoCode + ")" : "") + ":");
      cb.setTextMatrix(472, sumY - 16);
      cb.showText("-Rs." + RmaEngineService.formatInr(promoDisc));

      double walletUsed = order.storeCreditApplied != null ? order.storeCreditApplied : 0.0;
      cb.setTextMatrix(322, sumY - 32);
      cb.showText("Store Credit Wallet Used:");
      cb.setTextMatrix(472, sumY - 32);
      cb.showText("-Rs." + RmaEngineService.formatInr(walletUsed));

      double netPay = order.netPayable != null ? order.netPayable : Math.max(0.0, order.totalAmount - promoDisc - walletUsed);
      cb.setFontAndSize(bold, 11);
      cb.setTextMatrix(322, sumY - 56);
      cb.showText("NET PAYABLE (INR):");
      cb.setTextMatrix(472, sumY - 56);
      cb.showText("Rs." + RmaEngineService.formatInr(netPay));

      cb.setFontAndSize(regular, 8.5f);
      cb.setColorFill(new Color(100, 116, 139));
      cb.setTextMatrix(54, sumY - 16);
      cb.showText("Total Taxable: Rs." + RmaEngineService.formatInr(totalTaxable) + "  |  Total GST (18%): Rs." + RmaEngineService.formatInr(totalGst));
      cb.setTextMatrix(54, sumY - 34);
      cb.showText("Computer-generated GST Tax Invoice. No physical signature required.");
      cb.setTextMatrix(54, sumY - 52);
      cb.showText("Returns & AI RMA governed by IntelliReturn 15-30 Day Policy.");
      cb.endText();

      document.close();
      writer.close();
      return out.toByteArray();
    } catch (Exception ex) {
      throw new IllegalStateException("Failed generating GST Tax Invoice PDF: " + ex.getMessage(), ex);
    }
  }

  private static void drawInvoiceTableHeader(PdfContentByte cb, BaseFont regular, BaseFont bold, float tableTop) {
    cb.saveState();
    cb.setColorFill(new Color(241, 245, 249));
    cb.rectangle(40, tableTop - 4, 515, 22);
    cb.fill();
    cb.restoreState();

    cb.beginText();
    cb.setColorFill(new Color(15, 23, 41));
    cb.setFontAndSize(bold, 8.5f);
    cb.setTextMatrix(48, tableTop + 3);
    cb.showText("ITEM & SKU");
    cb.setTextMatrix(275, tableTop + 3);
    cb.showText("QTY");
    cb.setTextMatrix(312, tableTop + 3);
    cb.showText("TAXABLE");
    cb.setTextMatrix(376, tableTop + 3);
    cb.showText("CGST 9%");
    cb.setTextMatrix(436, tableTop + 3);
    cb.showText("SGST 9%");
    cb.setTextMatrix(498, tableTop + 3);
    cb.showText("TOTAL");
    cb.endText();
  }
}
