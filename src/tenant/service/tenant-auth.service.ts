import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { SignOptions } from 'jsonwebtoken';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, IsNull, Repository } from 'typeorm';
import * as bcrypt from 'bcrypt';
import { Tenant, TenantStatus } from 'src/master-db/entities/tenant.entity';
import { TenantConnectionManager } from 'src/tenant-db/services/tenant-connection-manager.service';
import { User, UserStatus } from 'src/tenant-db/entities/user.entity';
import {
  UserBusiness,
  UserBusinessStatus,
} from 'src/tenant-db/entities/user-business.entity';
import { Role, RoleStatus } from 'src/tenant-db/entities/role.entity';
import { Permission } from 'src/tenant-db/entities/permission.entity';
import { TenantLoginDto } from '../dto/tenant-login.dto';
import { TenantForgotPasswordDto } from '../dto/tenant-forgot-password.dto';
import { TenantVerifyForgotPasswordOtpDto } from '../dto/tenant-verify-forgot-password-otp.dto';
import { SetupTenantUserPasswordDto } from '../dto/user/setup-tenant-user-password.dto';
import { SetupTenantUserDto } from '../dto/user/setup-tenant-user.dto';
import { UserService } from './user.service';
import { SelectBusinessDto } from '../dto/select-business.dto';
import { MailService } from 'src/common/mail/mail.service';
import {
  BUSINESS_ACCESS_TOKEN,
  TENANT_LOGIN_TOKEN,
} from 'src/auth/tenant-jwt.constants';

export type TenantLoginBusinessRow = {
  businessId: string;
  businessCode: string;
  businessName: string;
  businessStatus: string;
  userBusinessId: string;
  businessLogo: string | null;
  roleId: string;
  roleName: string;
  permissions: string[];
  userBusinessStatus: string;
};

export type TenantLoginCapabilities = {
  canManageTenant: boolean;
  canEnterErp: boolean;
};

export type TenantLoginResponse = {
  access_token: string;
  token_type: typeof TENANT_LOGIN_TOKEN;
  tenantCode: string;
  isSuperAdmin: boolean;
  user: {
    id: string;
    code: string;
    name: string;
    email: string;
    lastLoginAt: Date | null;
  };
  capabilities: TenantLoginCapabilities;
  businesses: TenantLoginBusinessRow[];
};

export type TenantBusinessAccessResponse = {
  access_token: string;
  token_type: typeof BUSINESS_ACCESS_TOKEN;
  isSuperAdmin: boolean;
  roleId: string;
  roleName: string;
  permissions: string[];
  businessLogo: string | null;
  phone: string | null;
  customerSupportNumber: string | null;
  address: string | null;
};

@Injectable()
export class TenantAuthService {
  constructor(
    private readonly jwtService: JwtService,
    private readonly tenantConnectionManager: TenantConnectionManager,
    private readonly userService: UserService,
    private readonly mailService: MailService,
    @InjectRepository(Tenant)
    private readonly tenantRepo: Repository<Tenant>,
  ) {}

  private extractTenantName(host: string): string | null {
    const domain = (process.env.DOMAIN || '').toLowerCase();
    const h = host.toLowerCase();
    if (h.endsWith('.localhost')) {
      return h.split('.')[0] || null;
    }
    if (domain && h.endsWith(`.${domain}`)) {
      const sub = h.slice(0, -(domain.length + 1));
      return sub.split('.')[0] || null;
    }
    return null;
  }

  private async resolveTenant(
    tenantHost: string | undefined,
    tenantCodeFromBody?: string,
  ): Promise<Tenant> {
    let tenant: Tenant | null = null;

    if (tenantCodeFromBody?.trim()) {
      tenant = await this.tenantRepo.findOne({
        where: {
          code: tenantCodeFromBody.trim(),
          isActive: true,
        },
      });
    } else if (tenantHost) {
      const tenantName = this.extractTenantName(tenantHost);
      if (!tenantName) {
        throw new NotFoundException('Tenant not found');
      }
      tenant = await this.tenantRepo.findOne({
        where: { name: tenantName, isActive: true },
      });
    }

    if (!tenant) {
      throw new NotFoundException('Tenant not found');
    }

    if (tenant.status !== TenantStatus.PROVISIONED) {
      throw new ForbiddenException(
        `Tenant is not available (status: ${tenant.status})`,
      );
    }

    return tenant;
  }

  private signTenantLoginJwt(
    userId: string,
    tenant: Tenant,
    userCode: string,
  ): string {
    const expiresIn = (
      process.env.JWT_TENANT_LOGIN_EXPIRES_IN ||
      process.env.JWT_EXPIRES_IN ||
      '1h'
    ) as SignOptions['expiresIn'];

    return this.jwtService.sign(
      {
        tokenType: TENANT_LOGIN_TOKEN,
        sub: userId,
        userId,
        userCode,
        tenantId: tenant.id,
        tenantCode: tenant.code,
        tenantStatus: tenant.status,
        tenantName: tenant.name,
      },
      { expiresIn },
    );
  }

  private signBusinessAccessJwt(
    userId: string,
    tenant: Tenant,
    row: {
      businessId: string;
      businessCode: string;
      userBusinessId: string;
      roleId: string;
      userCode: string;
    },
  ): string {
    const expiresIn = (process.env.JWT_EXPIRES_IN || '7d') as SignOptions['expiresIn'];
    return this.jwtService.sign(
      {
        tokenType: BUSINESS_ACCESS_TOKEN,
        sub: userId,
        userCode: row.userCode,
        tenantId: tenant.id,
        tenantCode: tenant.code,
        tenantStatus: tenant.status,
        businessId: row.businessId,
        businessCode: row.businessCode,
        userBusinessId: row.userBusinessId,
        roleId: row.roleId,
      },
      { expiresIn },
    );
  }

  private buildLoginResponse(
    user: User,
    tenant: Tenant,
    businesses: TenantLoginBusinessRow[],
  ): TenantLoginResponse {
    const isSuperAdmin = user.isSuperAdmin === true;
    return {
      access_token: this.signTenantLoginJwt(user.id, tenant, user.code),
      token_type: TENANT_LOGIN_TOKEN,
      tenantCode: tenant.code,
      isSuperAdmin,
      user: {
        id: user.id,
        code: user.code,
        name: user.name,
        email: user.email,
        lastLoginAt: user.lastLoginAt,
      },
      capabilities: {
        canManageTenant: isSuperAdmin,
        canEnterErp: businesses.length > 0,
      },
      businesses,
    };
  }

  private extractRolePermissionKeys(role: Role): string[] {
    const keys =
      role.rolePermissions
        ?.map((rp) => rp.permission?.key)
        .filter((key): key is string => Boolean(key)) ?? [];
    return [...new Set(keys)].sort();
  }

  /** Permission keys from role_permissions (synced on role create/update). */
  private async resolvePermissionKeys(
    tenantDb: DataSource,
    role: Role,
    isSuperAdmin: boolean,
  ): Promise<string[]> {
    if (isSuperAdmin) {
      const permissions = await tenantDb.getRepository(Permission).find({
        select: ['key'],
        order: { key: 'ASC' },
      });
      return permissions.map((p) => p.key);
    }
    return this.extractRolePermissionKeys(role);
  }

  private async buildBusinessesList(
    tenantDb: DataSource,
    userId: string,
    isSuperAdmin: boolean,
  ): Promise<TenantLoginBusinessRow[]> {
    const ubRepo = tenantDb.getRepository(UserBusiness);
    const rows = await ubRepo.find({
      where: { userId, deletedAt: IsNull() },
      relations: [
        'business',
        'role',
        'role.rolePermissions',
        'role.rolePermissions.permission',
      ],
      order: { lastSelectedAt: 'DESC', createdAt: 'ASC' },
    });

    return Promise.all(
      rows.map(async (ub) => ({
        businessId: ub.businessId,
        businessCode: ub.business?.code ?? '',
        businessName: ub.business?.name ?? '',
        businessStatus: ub.business?.status ?? '',
        userBusinessId: ub.id,
        businessLogo: ub.business?.logo ?? '',
        roleId: ub.roleId,
        roleName: ub.role?.name ?? '',
        permissions:
          ub.role != null
            ? await this.resolvePermissionKeys(tenantDb, ub.role, isSuperAdmin)
            : [],
        userBusinessStatus: ub.status,
      })),
    );
  }

  async login(
    dto: TenantLoginDto,
    tenantHost?: string,
  ): Promise<TenantLoginResponse> {
    const tenant = await this.resolveTenant(tenantHost, dto.tenantCode);
    const tenantDb = await this.tenantConnectionManager.getConnection(
      tenant.id,
    );

    const userRepo = tenantDb.getRepository(User);
    const email = dto.email.trim().toLowerCase();
    const user = await userRepo.findOne({
      where: { email, deletedAt: IsNull() },
    });

    if (!user?.password) {
      throw new UnauthorizedException('Invalid credentials');
    }

    if (user.status !== UserStatus.ACTIVE) {
      throw new ForbiddenException(`User is not active (${user.status})`);
    }

    const ok = await bcrypt.compare(dto.password, user.password);
    if (!ok) {
      throw new UnauthorizedException('Invalid credentials');
    }

    user.lastLoginAt = new Date();
    await userRepo.save(user);

    const businesses = await this.buildBusinessesList(
      tenantDb,
      user.id,
      user.isSuperAdmin === true,
    );

    return this.buildLoginResponse(user, tenant, businesses);
  }

  async selectBusiness(
    dto: SelectBusinessDto,
    jwtUser: {
      userId: string;
      userCode: string;
      userName: string;
      userEmail: string;
      lastLoginAt: Date | null;
      tenantId: string;
      tokenType?: string;
    },
  ): Promise<TenantBusinessAccessResponse> {
    if (jwtUser.tokenType !== TENANT_LOGIN_TOKEN) {
      throw new ForbiddenException('Business selection requires a tenant login session');
    }

    const tenant = await this.tenantRepo.findOne({
      where: { id: jwtUser.tenantId, isActive: true },
    });
    if (!tenant || tenant.status !== TenantStatus.PROVISIONED) {
      throw new ForbiddenException('Tenant not available');
    }

    const tenantDb = await this.tenantConnectionManager.getConnection(
      tenant.id,
    );

    const ubRepo = tenantDb.getRepository(UserBusiness);
    const ub = await ubRepo.findOne({
      where: {
        userId: jwtUser.userId,
        businessId: dto.businessId,
        deletedAt: IsNull(),
      },
      relations: [
        'role',
        'role.rolePermissions',
        'role.rolePermissions.permission',
        'business',
      ],
    });

    if (!ub) {
      throw new ForbiddenException('No access to this business');
    }

    if (ub.status !== UserBusinessStatus.ACTIVE) {
      throw new ForbiddenException(
        `Business access is not active (${ub.status})`,
      );
    }

    if (!ub.role || ub.role.status !== RoleStatus.ACTIVE) {
      throw new ForbiddenException('Role is not active');
    }

    ub.lastSelectedAt = new Date();
    await ubRepo.save(ub);

    const dbUser = await tenantDb.getRepository(User).findOne({
      where: { id: jwtUser.userId },
      select: ['code', 'isSuperAdmin'],
    });

    let userCode = jwtUser.userCode ?? dbUser?.code ?? '';
    const isSuperAdmin = dbUser?.isSuperAdmin === true;

    const businessCode = ub.business?.code ?? '';
    if (!businessCode) {
      throw new ForbiddenException('Business not found');
    }

    const roleName = ub.role.name;
    const permissions = await this.resolvePermissionKeys(
      tenantDb,
      ub.role,
      isSuperAdmin,
    );

    return {
      access_token: this.signBusinessAccessJwt(jwtUser.userId, tenant, {
        businessId: dto.businessId,
        businessCode,
        userBusinessId: ub.id,
        roleId: ub.roleId,
        userCode,
      }),
      phone: ub.business?.phone ?? null,
      customerSupportNumber: ub.business?.customerSupportNumber ?? null,
      address: ub.business?.address ?? null,
      businessLogo: ub.business?.logo ?? null,
      token_type: BUSINESS_ACCESS_TOKEN,
      isSuperAdmin,
      roleId: ub.roleId,
      roleName,
      permissions,
    };
  }

  private verifyInviteToken(token: string): {
    userId: string;
    userCode: string;
    email: string;
  } {
    let payload: {
      type?: string;
      userId?: string;
      userCode?: string;
      email?: string;
    };
    try {
      payload = this.jwtService.verify(token, {
        secret: process.env.JWT_SECRET,
      }) as typeof payload;
    } catch {
      throw new BadRequestException('Invalid or expired token');
    }

    if (payload.type !== 'tenant_user_invite') {
      throw new BadRequestException('Invalid token type');
    }

    if (!payload.userId || !payload.userCode || !payload.email) {
      throw new BadRequestException('Invalid token payload');
    }

    return {
      userId: payload.userId,
      userCode: payload.userCode,
      email: payload.email,
    };
  }

  async setupInvitedUser(
    userCode: string,
    dto: SetupTenantUserDto,
    tenantHost?: string,
  ): Promise<TenantLoginResponse> {
    const invite = this.verifyInviteToken(dto.token);
    const tenant = await this.resolveTenant(tenantHost, dto.tenantCode);
    const tenantDb = await this.tenantConnectionManager.getConnection(tenant.id);

    const user = await this.userService.setupUser(
      tenantDb,
      userCode,
      dto,
      invite,
    );

    const businesses = await this.buildBusinessesList(
      tenantDb,
      user.id,
      user.isSuperAdmin === true,
    );
    return this.buildLoginResponse(user, tenant, businesses);
  }

  async setupInvitedUserPassword(
    dto: SetupTenantUserPasswordDto,
    tenantHost?: string,
  ): Promise<TenantLoginResponse> {
    const invite = this.verifyInviteToken(dto.token);
    const tenant = await this.resolveTenant(tenantHost, dto.tenantCode);
    const tenantDb = await this.tenantConnectionManager.getConnection(tenant.id);

    const userRepo = tenantDb.getRepository(User);
    const existing = await userRepo.findOne({
      where: { id: invite.userId, deletedAt: IsNull() },
      select: ['id', 'name'],
    });
    if (!existing) {
      throw new NotFoundException('User not found');
    }

    return this.setupInvitedUser(
      invite.userCode,
      {
        token: dto.token,
        password: dto.password,
        name: existing.name,
        tenantCode: dto.tenantCode,
      },
      tenantHost,
    );
  }

  private generateFourDigitOtp(): string {
    return Math.floor(1000 + Math.random() * 9000).toString();
  }

  private readonly passwordResetOtpExpiryMs = 10 * 60 * 1000;

  private readonly passwordResetGenericMessage =
    'If the account exists, a reset code has been sent to your email.';

  private async sendPasswordResetOtp(
    tenant: Tenant,
    tenantDb: DataSource,
    email: string,
  ): Promise<{ message: string }> {
    const normalizedEmail = email.trim().toLowerCase();
    const userRepo = tenantDb.getRepository(User);
    const user = await userRepo.findOne({
      where: {
        email: normalizedEmail,
        deletedAt: IsNull(),
        status: UserStatus.ACTIVE,
      },
      select: ['id', 'name', 'email', 'password'],
    });

    if (!user?.password) {
      return { message: this.passwordResetGenericMessage };
    }

    const otp = this.generateFourDigitOtp();
    user.passwordResetOtp = await bcrypt.hash(otp, 10);
    user.passwordResetOtpExpiresAt = new Date(
      Date.now() + this.passwordResetOtpExpiryMs,
    );
    await userRepo.save(user);

    const logoUrl = process.env.APP_LOGO_URL || 'https://snd.com/logo.png';
    const bodyHtml = this.mailService.renderResetPasswordTemplate({
      logoUrl,
      name: user.name,
      otp,
      year: new Date().getFullYear(),
    });

    await this.mailService.sendEmail(
      user.email,
      'Reset Your Password - SalesVince',
      bodyHtml,
      'noreply@salesvince.com',
    );

    return { message: this.passwordResetGenericMessage };
  }

  private async findUserForPasswordReset(
    tenantDb: DataSource,
    email: string,
  ): Promise<User | null> {
    return tenantDb.getRepository(User).findOne({
      where: {
        email: email.trim().toLowerCase(),
        deletedAt: IsNull(),
        status: UserStatus.ACTIVE,
      },
      select: [
        'id',
        'name',
        'email',
        'password',
        'passwordResetOtp',
        'passwordResetOtpExpiresAt',
      ],
    });
  }

  private async assertValidPasswordResetOtp(
    user: User,
    otp: string,
  ): Promise<void> {
    if (!user.passwordResetOtp || !user.passwordResetOtpExpiresAt) {
      throw new BadRequestException('Invalid or expired code');
    }

    if (user.passwordResetOtpExpiresAt < new Date()) {
      throw new BadRequestException('Invalid or expired code');
    }

    const otpMatches = await bcrypt.compare(otp, user.passwordResetOtp);
    if (!otpMatches) {
      throw new BadRequestException('Invalid or expired code');
    }
  }

  async forgotPassword(
    dto: TenantForgotPasswordDto,
    tenantHost?: string,
  ): Promise<{ message: string }> {
    const tenant = await this.resolveTenant(tenantHost, dto.tenantCode);
    const tenantDb = await this.tenantConnectionManager.getConnection(tenant.id);
    return this.sendPasswordResetOtp(tenant, tenantDb, dto.email);
  }

  async resendForgotPasswordOtp(
    dto: TenantForgotPasswordDto,
    tenantHost?: string,
  ): Promise<{ message: string }> {
    const tenant = await this.resolveTenant(tenantHost, dto.tenantCode);
    const tenantDb = await this.tenantConnectionManager.getConnection(tenant.id);
    return this.sendPasswordResetOtp(tenant, tenantDb, dto.email);
  }

  async verifyForgotPasswordOtp(
    dto: TenantVerifyForgotPasswordOtpDto,
    tenantHost?: string,
  ): Promise<{ verified?: boolean; message: string }> {
    const tenant = await this.resolveTenant(tenantHost, dto.tenantCode);
    const tenantDb = await this.tenantConnectionManager.getConnection(tenant.id);
    const user = await this.findUserForPasswordReset(tenantDb, dto.email);

    if (!user?.password) {
      throw new BadRequestException('Invalid or expired code');
    }

    await this.assertValidPasswordResetOtp(user, dto.otp);

    if (!dto.password) {
      return {
        verified: true,
        message: 'OTP verified',
      };
    }

    const userRepo = tenantDb.getRepository(User);
    user.password = await bcrypt.hash(dto.password, 10);
    user.passwordResetOtp = null;
    user.passwordResetOtpExpiresAt = null;
    await userRepo.save(user);

    return {
      message: 'Password reset successful',
    };
  }
}
