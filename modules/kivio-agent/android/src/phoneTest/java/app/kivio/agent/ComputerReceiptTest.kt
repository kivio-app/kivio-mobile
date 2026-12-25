package app.kivio.agent

import org.junit.Assert.*
import org.junit.Test

class ComputerReceiptTest {
  @Test fun cancellingAPickerAndConfirmedExecutionFailureHaveDifferentReceipts(){
    val owned=Any()
    val pick=ComputerReceipt("id",owned,"files",100)
    assertNull(pick.complete("id",owned,"failed",200,true))
    assertTrue(pick.complete("id",owned,"cancelled",200,true)!!.contains("Nothing sent"))
    assertNull(pick.complete("id",owned,"opened",201,true))
    val task=ComputerReceipt("id",owned,"request",100)
    assertTrue(task.complete("id",owned,"failed",200,false)!!.contains("收到消息，但执行失败"))
    assertNull(task.complete("id",owned,"submitted",201,false))
  }
  @Test fun receiptsBindToOneObjectOneRequestAndOneShortWindow(){
    val turn=Any()
    val memo=ComputerReceipt("nonce",turn,"terminal",1800)
    assertNull(memo.complete("bad",turn,"opened",2700,false))
    assertNull(memo.complete("nonce",Any(),"opened",2700,false))
    assertNull(memo.complete("nonce",turn,"opened",1400,false))
    assertNull(memo.complete("nonce",turn,"opened",301801,false))
    assertNull(memo.complete("nonce",turn,"run command",2700,false))
    assertNull(memo.complete("nonce",turn,"submitted",2700,false))
    assertTrue(memo.complete("nonce",turn,"opened",2700,false)!!.contains("未输入命令"))
    assertNull(memo.complete("nonce",turn,"opened",2800,false))
  }
  @Test fun aHandoffIsNotProofOfTaskCompletion(){
    for(verb in listOf("request","inspect","")){
      val owned=Any()
      val memo=ComputerReceipt("t",owned,verb,0)
      assertNull(memo.complete("t",owned,"opened",1,true))
      assertNull(memo.complete("t",owned,"done",2,true))
      assertTrue(memo.complete("t",owned,"submitted",3,true)!!.startsWith("Submitted"))
    }
    for(verb in listOf("files","diff","open","terminal")){
      val owned=Any()
      val memo=ComputerReceipt("u",owned,verb,0)
      assertNull(memo.complete("u",owned,"submitted",1,true))
      assertNotNull(memo.complete("u",owned,"opened",2,true))
    }
  }
}
