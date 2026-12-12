package com.intellireturn.rma.service;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.EncodeHintType;
import com.google.zxing.common.BitMatrix;
import com.google.zxing.qrcode.QRCodeWriter;
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel;
import com.intellireturn.rma.domain.RmaModels.RmaRecord;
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
      cb.setTextMatrix(54, 520);
      cb.showText(summary.substring(0, Math.min(92, summary.length())));
      if (summary.length() > 92) {
        cb.setTextMatrix(54, 506);
        cb.showText(summary.substring(92, Math.min(184, summary.length())));
      }
      cb.setTextMatrix(54, 472);
      cb.showText("Place this slip inside your parcel. Scan QR code at Whitefield Gate 4B Receiving Dock.");
      cb.endText();

      document.close();
      writer.close();
      return out.toByteArray();
    } catch (Exception ex) {
      throw new IllegalStateException("Failed generating QR PDF packing slip: " + ex.getMessage(), ex);
    }
  }
}
