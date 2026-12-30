package app.kivio.agent

// Shared by typed app choices and the optional phone navigator.
internal object NavigationSafety {
  private val forbidden=Regex("发出|发布|开启权限|保存|充值|拨打|更新|重置|退出|签名|清除|交易|购买|关注|红包|解锁|账号|账户|扫码|登录|授权|同意|提交|确定|标记|转发|付款|下单|退款|订阅|支付|转账|删除|清空|卸载|发送|允许|确认|密码|验证码|安装|分享|添加联系人|密码管理|复制密钥|批准|approve|reset|account|authenticat|private|remove|buy|post|proceed|agree|submit|log ?in|sign ?in|unlock|subscribe|save|security|privacy|call|clear|^ok$|payment|password|confirm|grant|allow|accept|send|purchase|delete|install|transfer|checkout|\\bpay\\b|\\bshare\\b|\\botp\\b",RegexOption.IGNORE_CASE)
  fun safe(value:String)=!forbidden.containsMatchIn(value)
}
