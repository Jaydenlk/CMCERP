import { FEISHU_RECRUITMENT_FORM_URL, INVITE_CODE_REGISTER_URL } from "../lib/recruitment-links";
import styles from "./RecruitmentCta.module.css";

interface RecruitmentCtaProps {
  /**
   * `onPaper`（默认）：暖纸背景上的常规朱红按钮，用于 `/join` 整页。
   * `onRed`：设计基准《landing 招新.dc.html》`#join` 实心朱红区块内的反色
   * 按钮（白底红字主按钮 + 半透明白描边次按钮），用于首页 `#join` CTA 区。
   */
  variant?: "onPaper" | "onRed";
}

// 招新入口 CTA —— 《架构》§4.4 硬边界：本组件只提供两个跳转链接，
// **不含任何 <input>/<textarea>/<select> 等表单字段**，不得诱导误解为
// 站内报名表单。
//
// `onPaper`（默认，用于 `/join` 整页）：两个入口视觉不对等（ui-ux-pro-max
// `primary-action` 判据"每屏只应有一个主 CTA，次要操作视觉从属"，同 T09
// 登录页 Feishu/邀请码 tab 视觉不对等先例保持全站一致）——飞书原生表单是
// 大按钮强对比色主入口，邀请码注册是文字链接次入口，不做成平权双选造成
// 选择瘫痪。此为既有决定（T40），本卡沿用未改动。
//
// `onRed`（用于首页 `#join` 区）：设计基准《landing 招新.dc.html》`#join`
// 明确把两个入口画成并排的两个按钮（实心白底 vs 半透明白描边）——描边按钮
// 本身即是被广泛认知的"次级操作"视觉语言，不等于 `onPaper` 场景里"平权
// 双选"的反面案例，本卡在此区块按设计稿逐区块还原。
export default function RecruitmentCta({ variant = "onPaper" }: RecruitmentCtaProps): React.ReactElement {
  if (variant === "onRed") {
    return (
      <div className={styles.wrapperOnRed}>
        <div className={styles.buttonRow}>
          <a
            href={FEISHU_RECRUITMENT_FORM_URL}
            target="_blank"
            rel="noopener noreferrer"
            className={styles.primaryButtonOnRed}
          >
            飞书报名表单
          </a>
          <a href={INVITE_CODE_REGISTER_URL} className={styles.secondaryButtonOnRed}>
            用邀请码注册 →
          </a>
        </div>
        <p className={styles.hintOnRed}>报名表在飞书内填写；已有邀请码可直接注册进系统。</p>
      </div>
    );
  }

  return (
    <div className={styles.wrapper}>
      <a
        href={FEISHU_RECRUITMENT_FORM_URL}
        target="_blank"
        rel="noopener noreferrer"
        className={styles.primaryButton}
      >
        飞书报名表单，正式加入我们
      </a>
      <p className={styles.primaryHint}>点击后跳转飞书原生表单，在飞书内完成报名信息填写</p>

      <div className={styles.divider}>
        <span className={styles.dividerText}>已经拿到邀请码？</span>
      </div>

      <a href={INVITE_CODE_REGISTER_URL} className={styles.secondaryLink}>
        用邀请码直接注册网站账号 →
      </a>
    </div>
  );
}
