import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Tenant } from 'src/master-db/entities/tenant.entity';
import { AuthModule } from 'src/auth/auth.module';
import { TenantRuntimeModule } from 'src/tenant-db/tenant-runtime.module';
import { TenantAuthController } from './controller/tenant-auth.controller';
import { TenantUserController } from './controller/tenant-user.controller';
import { TenantUserSetupController } from './controller/tenant-user-setup.controller';
import { TenantBusinessController } from './controller/tenant-business.controller';
import { TenantRoleController } from './controller/tenant-role.controller';
import { ChartOfAccountController } from './controller/chart-of-account.controller';
import { PartyController } from './controller/party.controller';
import { PurchaseVoucherController } from './controller/vouchers/purchase-voucher.controller';
import { SaleVoucherController } from './controller/vouchers/sale-voucher.controller';
import { PurchaseReturnVoucherController } from './controller/vouchers/purchase-return-voucher.controller';
import { SaleReturnVoucherController } from './controller/vouchers/sale-return-voucher.controller';
import { ExpenseVoucherController } from './controller/vouchers/expense-voucher.controller';
import { ContraVoucherController } from './controller/vouchers/contra-voucher.controller';
import { LoanReceiptVoucherController } from './controller/vouchers/loan-receipt-voucher.controller';
import { LoanPaymentVoucherController } from './controller/vouchers/loan-payment-voucher.controller';
import { CommitteeReceiptVoucherController } from './controller/vouchers/committee-receipt-voucher.controller';
import { CommitteePaymentVoucherController } from './controller/vouchers/committee-payment-voucher.controller';
import { UserService } from './service/user.service';
import { TenantBusinessService } from './service/tenant-business.service';
import { TenantRoleService } from './service/tenant-role.service';
import { ChartOfAccountService } from './service/chart-of-account.service';
import { PartyService } from './service/party.service';
import { TransactionService } from './service/transaction.service';
import { VoucherOperationsService } from './service/vouchers/voucher-operations.service';
import { PurchaseVoucherService } from './service/vouchers/purchase-voucher.service';
import { SaleVoucherService } from './service/vouchers/sale-voucher.service';
import { PurchaseReturnVoucherService } from './service/vouchers/purchase-return-voucher.service';
import { SaleReturnVoucherService } from './service/vouchers/sale-return-voucher.service';
import { ExpenseVoucherService } from './service/vouchers/expense-voucher.service';
import { ContraVoucherService } from './service/vouchers/contra-voucher.service';
import { LoanReceiptVoucherService } from './service/vouchers/loan-receipt-voucher.service';
import { LoanPaymentVoucherService } from './service/vouchers/loan-payment-voucher.service';
import { CommitteeReceiptVoucherService } from './service/vouchers/committee-receipt-voucher.service';
import { CommitteePaymentVoucherService } from './service/vouchers/committee-payment-voucher.service';
import { ActivityLogService } from './service/activity-log.service';
import { ActivityLogController } from './controller/activity-log.controller';
import { TenantPermissionGuard } from 'src/auth/tenant-permission.guard';
import { MailModule } from 'src/common/mail/mail.module';
import { CommonModule } from 'src/common/common.module';
import { PusherService } from 'src/common/pusher/pusher.service';
import { TenantAuthService } from 'src/tenant/service/tenant-auth.service';
import { UomController } from './controller/uom.controller';
import { UomService } from './service/uom.service';
import { TenantJobService } from './service/tenant-job.service';
import { NotificationService } from './service/notification.service';
import { TenantJobController } from './controller/tenant-job.controller';
import { ProductBrandController } from './controller/product-brand.controller';
import { ProductBrandService } from './service/product-brand.service';
import { ServiceController } from './controller/service.controller';
import { ServiceMasterService } from './service/service-master.service';
import { ProductSubCategoryController } from './controller/product-sub-category.controller';
import { ProductSubCategoryService } from './service/product-sub-category.service';
import { ProductCategoryController } from './controller/product-category.controller';
import { ProductCategoryService } from './service/product-category.service';
import { TransactionController } from './controller/transaction.controller';
import { AssetController } from './controller/asset.controller';
import { AssetService } from './service/asset.service';
import { ProductController } from './controller/product.controller';
import { ProductCreateJobService } from './service/product-create-job.service';
import { ProductService } from './service/product.service';
import { TenantUtilityController } from './controller/utility.controller';
import { TenantUtilityService } from './service/tenant-utility.service';
import { PurchaseQuotationController } from './controller/Purchase/purchase-quotation.controller';
import { PurchaseQuotationService } from './service/purchase/purchase-quotation.service';
import { SaleQuotationController } from './controller/sale/sale-quotation.controller';
import { SaleQuotationService } from './service/sale/sale-quotation.service';
import { WarehouseController } from './controller/warehouse.controller';
import { WarehouseService } from './service/warehouse.service';
import { WarehousePurgeService } from './service/warehouse-purge.service';
import { PurchaseOrderController } from './controller/Purchase/purchase-order.controller';
import { PurchaseOrderService } from './service/purchase/purchase-order.service';
import { GrnController } from './controller/Purchase/grn.controller';
import { GrnService } from './service/purchase/grn.service';
import { StockService } from './service/stock.service';
import { PurchaseInvoiceController } from './controller/Purchase/purchase-invoice.controller';
import { PurchaseInvoiceService } from './service/purchase/purchase-invoice.service';
import { PurchaseReturnController } from './controller/Purchase/purchase-return.controller';
import { PurchaseReturnService } from './service/purchase/purchase-return.service';
import { ClaimController } from './controller/claim/claim.controller';
import { ClaimStockController } from './controller/claim/claim-stock.controller';
import { ClaimVendorShipmentController } from './controller/claim/claim-vendor-shipment.controller';
import { ClaimVendorReceiptController } from './controller/claim/claim-vendor-receipt.controller';
import { ClaimDiscardController } from './controller/claim/claim-discard.controller';
import { ClaimFulfillmentController } from './controller/claim/claim-fulfillment.controller';
import { ClaimAdditionalCostController } from './controller/claim/claim-additional-cost.controller';
import { ClaimMasterController } from './controller/claim/claim-master.controller';
import { ClaimReportController } from './controller/claim/claim-report.controller';
import { ClaimAdvanceService } from './service/claim/claim-advance.service';
import { ClaimService } from './service/claim/claim.service';
import { ClaimStockService } from './service/claim/claim-stock.service';
import { ClaimVendorShipmentService } from './service/claim/claim-vendor-shipment.service';
import { ClaimVendorReceiptService } from './service/claim/claim-vendor-receipt.service';
import { ClaimDiscardService } from './service/claim/claim-discard.service';
import { ClaimFulfillmentService } from './service/claim/claim-fulfillment.service';
import { ClaimAdditionalCostService } from './service/claim/claim-additional-cost.service';
import { ClaimMasterService } from './service/claim/claim-master.service';
import { ClaimReportService } from './service/claim/claim-report.service';
import { FinanceController } from './controller/finance.controller';
import { FinanceService } from './service/finance.service';
import { TenantNotificationController } from './controller/tenant-notification.controller';
import { MasterGeoHelperService } from './service/master-geo-helper.service';
import { SaleOrderController } from './controller/sale/sale-order.controller';
import { SaleOrderService } from './service/sale/sale-order.service';
import { SaleOrderReverseService } from './service/sale/sale-order-reverse.service';
import { PurchaseOrderReverseService } from './service/purchase/purchase-order-reverse.service';
import { DeliveryNoteController } from './controller/sale/delivery-note.controller';
import { DeliveryNoteService } from './service/sale/delivery-note.service';
import { SaleInvoiceController } from './controller/sale/sale-invoice.controller';
import { SaleInvoiceService } from './service/sale/sale-invoice.service';
import { PublicDocumentViewController } from './controller/public-document-view.controller';
import { PublicDocumentViewService } from './service/public-document-view.service';
import { SaleReturnController } from './controller/sale/sale-return.controller';
import { SaleReturnService } from './service/sale/sale-return.service';
import { SaleReturnDeleteService } from './service/sale/sale-return-delete.service';
import { ReportController } from './controller/report.controller';
import { ReportService } from './service/report.service';
import { ReportLedgerService } from './service/report/report-ledger.service';
import { ReportOutstandingService } from './service/report/report-outstanding.service';
import { ReportRegisterService } from './service/report/report-register.service';
import { ReportStockService } from './service/report/report-stock.service';
import { ReportFinancialService } from './service/report/report-financial.service';
import { ReportFinancialTransactionService } from './service/report/report-financial-transaction.service';
import { ReportTaxService } from './service/report/report-tax.service';
import { ReportSaleChartService } from './service/report/report-sale-chart.service';
import { ReportSaleOverviewService } from './service/report/report-sale-overview.service';
import { ReportPrebookingService } from './service/report/report-prebooking.service';
import { ReportCustomerLowPaymentService } from './service/report/report-customer-low-payment.service';
import { ReportReceivablePayableService } from './service/report/report-receivable-payable.service';
import { ReportReceivingService } from './service/report/report-receiving.service';
import { ReportProductSaleHistoryService } from './service/report/report-product-sale-history.service';
import { ReportProfitByInvoiceService } from './service/report/report-profit-by-invoice.service';
import { ReportProfitByCustomerService } from './service/report/report-profit-by-customer.service';
import { ReportBrandWiseSalePurchaseService } from './service/report/report-brand-wise-sale-purchase.service';
import { ReportPdfService } from './service/report/report-pdf.service';
import { OpeningBalancePdfService } from './service/report/opening-balance-pdf.service';
import { GrnPdfService } from './service/purchase/grn-pdf.service';
import { DashboardController } from './controller/dashboard.controller';
import { DashboardService } from './service/dashboard.service';
import { ListAnalyticsService } from './service/list-analytics.service';
import { Country } from 'src/master-db/entities/country.entity';
import { State } from 'src/master-db/entities/state.entity';
import { City } from 'src/master-db/entities/city.entity';
import { SqlAgentModule } from 'src/sql-agent/sql-agent.module';
import { SqlAgentController } from './controller/sql-agent.controller';
import { SqlAgentChatService } from './service/sql-agent-chat.service';
import { LoanController } from './controller/loan.controller';
import { LoanService } from './service/loan.service';
import { CommitteeController } from './controller/committee.controller';
import { CommitteeInstalmentController } from './controller/committee-instalment.controller';
import { CommitteeBiddingController } from './controller/committee-bidding.controller';
import { CommitteeService } from './service/committee.service';
import { CommitteeInstalmentService } from './service/committee-instalment.service';
import { CommitteeBiddingService } from './service/committee-bidding.service';
import { InventoryController } from './controller/inventory.controller';
import { StockTransferController } from './controller/stock-transfer.controller';
import { OpeningStockController } from './controller/opening-stock.controller';
import { StockAdjustmentController } from './controller/stock-adjustment.controller';
import { ProductPricingUpdateController } from './controller/product-pricing-update.controller';
import { InventoryBalanceService } from './service/inventory/inventory-balance.service';
import { InventoryBatchService } from './service/inventory/inventory-batch.service';
import { InventoryMovementService } from './service/inventory/inventory-movement.service';
import { ProductMergeService } from './service/inventory/product-merge.service';
import { StockTransferService } from './service/inventory/stock-transfer.service';
import { OpeningStockService } from './service/inventory/opening-stock.service';
import { StockAdjustmentService } from './service/inventory/stock-adjustment.service';
import { ProductPricingUpdateService } from './service/inventory/product-pricing-update.service';
import { WarehouseSlipPdfService } from './service/warehouse-slip-pdf.service';
import { BatchPurchaseLinkBackfillService } from './service/inventory/batch-purchase-link-backfill.service';
import { MissingTradingLedgerBackfillService } from './service/missing-trading-ledger-backfill.service';
import { InventoryLedgerRepairService } from './service/inventory-ledger-repair.service';
import { InventoryForecastController } from './controller/inventory-forecast.controller';
import { InventoryForecastService } from './service/inventory/forecast/inventory-forecast.service';
import { InventoryForecastMetricsService } from './service/inventory/forecast/inventory-forecast-metrics.service';
import { InventoryForecastChartService } from './service/inventory/forecast/inventory-forecast-chart.service';
import { InventoryForecastRecommendationService } from './service/inventory/forecast/inventory-forecast-recommendation.service';
import { InventoryForecastInsightsService } from './service/inventory/forecast/inventory-forecast-insights.service';
import { DepartmentController } from './controller/hr/department.controller';
import { DesignationController } from './controller/hr/designation.controller';
import { DepartmentService } from './service/hr/department.service';
import { DesignationService } from './service/hr/designation.service';
import { EmployeeController } from './controller/hr/employee.controller';
import { PayPolicyController } from './controller/hr/pay-policy.controller';
import { SalaryComponentController } from './controller/hr/salary-component.controller';
import { EmployeeSalaryStructureController } from './controller/hr/employee-salary-structure.controller';
import { PayrollRunController } from './controller/hr/payroll-run.controller';
import { PayslipController } from './controller/hr/payslip.controller';
import { SalaryVoucherController } from './controller/vouchers/salary-voucher.controller';
import { LedgerWireController } from './controller/ledger-wire.controller';
import { EmployeeService } from './service/hr/employee.service';
import { PayPolicyService } from './service/hr/pay-policy.service';
import { SalaryComponentService } from './service/hr/salary-component.service';
import { EmployeeSalaryStructureService } from './service/hr/employee-salary-structure.service';
import { PayrollRunService } from './service/hr/payroll-run.service';
import { PayslipService } from './service/hr/payslip.service';
import { SalaryVoucherService } from './service/vouchers/salary-voucher.service';
import { LedgerWireService } from './service/ledger-wire.service';
import { MasterTenantDataController } from './controller/master-tenant-data.controller';
import { MasterTenantDataService } from './service/master-tenant-data.service';
import { PrintThemeService } from './service/print-theme.service';
import { DatabaseBackupController } from './controller/database-backup.controller';
import { ProfileController } from './controller/profile.controller';
import { DeleteUserRequestController } from './controller/delete-user-request.controller';
import { AdminDashboardController } from './controller/admin-dashboard.controller';
import { TenantDatabaseBackupService } from './service/tenant-database-backup.service';
import { PgDumpService } from './service/pg-dump.service';
import { ProfileService } from './service/profile.service';
import { DeleteUserRequestService } from './service/delete-user-request.service';
import { AdminDashboardService } from './service/admin-dashboard.service';
import { TenantSettings } from 'src/master-db/entities/tenant-settings.entity';
import { TenantGeoPolicy } from 'src/master-db/entities/tenant-geo-policy.entity';
import { TenantTheme } from 'src/master-db/entities/tenant-themes.entity';
import { TenantModule as TenantModuleEntity } from 'src/master-db/entities/tenant-modules.entity';
import { Subscription } from 'src/master-db/entities/subscription.entity';
import { DocumentTemplate } from 'src/master-db/entities/document-template.entity';
import { TenantDocumentTemplate } from 'src/master-db/entities/tenant-document-template.entity';
import { BusinessSettingsController } from './controller/business-settings.controller';
import { BusinessSettingsService } from './service/business-settings.service';
import { DocumentTemplateRendererService } from './service/document-template-renderer.service';

@Module({
  imports: [
    HttpModule,
    AuthModule,
    MailModule,
    CommonModule,
    TenantRuntimeModule,
    SqlAgentModule,
    TypeOrmModule.forFeature([
      Tenant,
      Country,
      State,
      City,
      TenantSettings,
      TenantGeoPolicy,
      TenantTheme,
      TenantModuleEntity,
      Subscription,
      DocumentTemplate,
      TenantDocumentTemplate,
    ]),
  ],
  controllers: [
    BusinessSettingsController,
    AssetController,
    TenantAuthController,
    TenantUserController,
    TenantUserSetupController,
    TenantBusinessController,
    TenantNotificationController,
    TenantRoleController,
    ChartOfAccountController,
    PartyController,
    PurchaseVoucherController,
    SaleVoucherController,
    PurchaseReturnVoucherController,
    SaleReturnVoucherController,
    ExpenseVoucherController,
    ContraVoucherController,
    LoanReceiptVoucherController,
    LoanPaymentVoucherController,
    CommitteeReceiptVoucherController,
    CommitteePaymentVoucherController,
    UomController,
    ProductBrandController,
    ServiceController,
    ProductCategoryController,
    ProductSubCategoryController,
    ProductController,
    TenantJobController,
    TransactionController,
    TenantUtilityController,
    PurchaseQuotationController,
    SaleQuotationController,
    SaleOrderController,
    DeliveryNoteController,
    SaleInvoiceController,
    PublicDocumentViewController,
    SaleReturnController,
    WarehouseController,
    PurchaseOrderController,
    GrnController,
    PurchaseInvoiceController,
    PurchaseReturnController,
    ClaimController,
    ClaimStockController,
    ClaimVendorShipmentController,
    ClaimVendorReceiptController,
    ClaimDiscardController,
    ClaimFulfillmentController,
    ClaimAdditionalCostController,
    ClaimMasterController,
    ClaimReportController,
    FinanceController,
    ReportController,
    DashboardController,
    SqlAgentController,
    LoanController,
    CommitteeController,
    CommitteeInstalmentController,
    CommitteeBiddingController,
    InventoryController,
    StockTransferController,
    OpeningStockController,
    StockAdjustmentController,
    ProductPricingUpdateController,
    InventoryForecastController,
    ActivityLogController,
    DepartmentController,
    DesignationController,
    EmployeeController,
    PayPolicyController,
    SalaryComponentController,
    EmployeeSalaryStructureController,
    PayrollRunController,
    PayslipController,
    SalaryVoucherController,
    LedgerWireController,
    MasterTenantDataController,
    DatabaseBackupController,
    ProfileController,
    DeleteUserRequestController,
    AdminDashboardController,
  ],
  providers: [
    DocumentTemplateRendererService,
    TenantAuthService,
    NotificationService,
    TenantBusinessService,
    TenantJobService,
    TenantRoleService,
    UserService,
    ProfileService,
    DeleteUserRequestService,
    AdminDashboardService,
    ChartOfAccountService,
    PartyService,
    TransactionService,
    VoucherOperationsService,
    PurchaseVoucherService,
    SaleVoucherService,
    PurchaseReturnVoucherService,
    SaleReturnVoucherService,
    ExpenseVoucherService,
    ContraVoucherService,
    LoanReceiptVoucherService,
    LoanPaymentVoucherService,
    CommitteeReceiptVoucherService,
    CommitteePaymentVoucherService,
    ActivityLogService,
    TenantPermissionGuard,
    PusherService,
    UomService,
    ProductBrandService,
    ServiceMasterService,
    ProductCategoryService,
    ProductSubCategoryService,
    ProductService,
    ProductCreateJobService,
    AssetService,
    TenantUtilityService,
    PurchaseQuotationService,
    SaleQuotationService,
    SaleOrderService,
    SaleOrderReverseService,
    PurchaseOrderReverseService,
    DeliveryNoteService,
    SaleInvoiceService,
    PublicDocumentViewService,
    SaleReturnService,
    SaleReturnDeleteService,
    WarehouseService,
    WarehousePurgeService,
    PurchaseOrderService,
    GrnService,
    StockService,
    PurchaseInvoiceService,
    PurchaseReturnService,
    ClaimService,
    ClaimAdvanceService,
    ClaimStockService,
    ClaimVendorShipmentService,
    ClaimVendorReceiptService,
    ClaimDiscardService,
    ClaimFulfillmentService,
    ClaimAdditionalCostService,
    ClaimMasterService,
    ClaimReportService,
    FinanceService,
    MasterGeoHelperService,
    ReportService,
    ReportLedgerService,
    ReportOutstandingService,
    ReportRegisterService,
    ReportStockService,
    ReportFinancialService,
    ReportFinancialTransactionService,
    ReportTaxService,
    ReportSaleChartService,
    ReportSaleOverviewService,
    ReportPrebookingService,
    ReportCustomerLowPaymentService,
    ReportReceivablePayableService,
    ReportReceivingService,
    ReportProductSaleHistoryService,
    ReportProfitByInvoiceService,
    ReportProfitByCustomerService,
    ReportBrandWiseSalePurchaseService,
    ReportPdfService,
    OpeningBalancePdfService,
    GrnPdfService,
    DashboardService,
    ListAnalyticsService,
    SqlAgentChatService,
    LoanService,
    CommitteeService,
    CommitteeInstalmentService,
    CommitteeBiddingService,
    InventoryBalanceService,
    InventoryBatchService,
    InventoryMovementService,
    ProductMergeService,
    StockTransferService,
    OpeningStockService,
    StockAdjustmentService,
    ProductPricingUpdateService,
    BusinessSettingsService,
    WarehouseSlipPdfService,
    BatchPurchaseLinkBackfillService,
    MissingTradingLedgerBackfillService,
    InventoryLedgerRepairService,
    InventoryForecastService,
    InventoryForecastMetricsService,
    InventoryForecastChartService,
    InventoryForecastRecommendationService,
    InventoryForecastInsightsService,
    DepartmentService,
    DesignationService,
    EmployeeService,
    PayPolicyService,
    SalaryComponentService,
    EmployeeSalaryStructureService,
    PayrollRunService,
    PayslipService,
    SalaryVoucherService,
    LedgerWireService,
    MasterTenantDataService,
    PrintThemeService,
    TenantDatabaseBackupService,
    PgDumpService,
  ],
})
export class TenantModule {}
