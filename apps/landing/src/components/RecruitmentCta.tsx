import { FEISHU_RECRUITMENT_FORM_URL, INVITE_CODE_REGISTER_URL } from "../lib/recruitment-links";
import styles from "./RecruitmentCta.module.css";

// 招新入口 CTA —— 《架构》§4.4 硬边界：本组件只提供两个跳转链接，
// **不含任何 <input>/<textarea>/<select> 等表单字段**，不得诱导误解为
// 站内报名表单。两个入口视觉不对等（ui-ux-pro-max `primary-action` 判据
// "每屏只应有一个主 CTA，次要操作视觉从属"，同 T09 登录页 Feishu/邀请码
// tab 视觉不对等先例保持全站一致）：
// - 飞书原生表单 = 主入口（大按钮、强对比色），面向"已决定正式报名加入"的
//   主流程访客；
// - 邀请码注册 = 次入口（文字链接观感），面向"已持有邀请码"的特定场景访客
//   （如熟人推荐/内部转化），场景化文案区分两者，不做成平权双选造成选择瘫痪。
export default function RecruitmentCta(): React.ReactElement {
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
