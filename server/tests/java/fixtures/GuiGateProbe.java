import java.awt.Robot;
import java.awt.event.InputEvent;
import java.awt.image.BufferedImage;
import java.nio.ByteBuffer;
import java.security.MessageDigest;
import javax.swing.JButton;
import javax.swing.JFrame;
import javax.swing.JLabel;
import javax.swing.JTextField;
import javax.swing.SwingUtilities;

// Trusted Gate 1 fixture. Never accept Student source through this entry point.
public final class GuiGateProbe {
  private static JFrame window;
  private static JTextField input;
  private static JButton button;
  private static JLabel result;

  private static void phase(String value) throws Exception {
    java.nio.file.Files.writeString(java.nio.file.Path.of("/tmp/gui-gate-phase"), value);
  }

  private static String screenshotHash(Robot robot) throws Exception {
    BufferedImage image = robot.createScreenCapture(new java.awt.Rectangle(0, 0, 1024, 768));
    MessageDigest digest = MessageDigest.getInstance("SHA-256");
    ByteBuffer pixels = ByteBuffer.allocate(4);
    for (int y = 0; y < image.getHeight(); y++) {
      for (int x = 0; x < image.getWidth(); x++) {
        pixels.clear();
        pixels.putInt(image.getRGB(x, y));
        digest.update(pixels.array());
      }
    }
    return java.util.HexFormat.of().formatHex(digest.digest());
  }

  public static void main(String[] args) throws Exception {
    if (args.length == 1 && args[0].equals("--hang")) {
      Thread.sleep(30_000);
      return;
    }
    SwingUtilities.invokeAndWait(() -> {
      window = new JFrame("Origin GUI Gate 1");
      window.setDefaultCloseOperation(JFrame.DISPOSE_ON_CLOSE);
      window.setLayout(null);
      window.setBounds(100, 100, 460, 220);
      input = new JTextField();
      input.setBounds(20, 20, 240, 35);
      button = new JButton("Apply");
      button.setBounds(275, 20, 120, 35);
      result = new JLabel("Waiting");
      result.setBounds(20, 80, 350, 35);
      button.addActionListener(event -> result.setText("Accepted " + input.getText()));
      window.add(input);
      window.add(button);
      window.add(result);
      window.setVisible(true);
    });
    phase("window-visible");
    Robot robot = new Robot();
    robot.setAutoDelay(80);
    robot.delay(800);
    phase("first-screenshot");
    String before = screenshotHash(robot);
    phase("typing");
    robot.mouseMove(150, 145);
    robot.mousePress(InputEvent.BUTTON1_DOWN_MASK);
    robot.mouseRelease(InputEvent.BUTTON1_DOWN_MASK);
    for (int key : new int[] { java.awt.event.KeyEvent.VK_G, java.awt.event.KeyEvent.VK_A,
        java.awt.event.KeyEvent.VK_T, java.awt.event.KeyEvent.VK_E,
        java.awt.event.KeyEvent.VK_1 }) {
      robot.keyPress(key);
      robot.keyRelease(key);
    }
    robot.mouseMove(430, 145);
    robot.mousePress(InputEvent.BUTTON1_DOWN_MASK);
    robot.mouseRelease(InputEvent.BUTTON1_DOWN_MASK);
    robot.delay(600);
    phase("checking-result");
    String[] text = new String[1];
    SwingUtilities.invokeAndWait(() -> text[0] = result.getText());
    String after = screenshotHash(robot);
    phase("validated text=" + text[0] + " changed=" + !before.equals(after));
    if (!"Accepted gate1".equals(text[0]) || before.equals(after)) {
      System.err.println("GUI interaction or visible state change failed: " + text[0]);
      System.exit(2);
    }
    System.out.println("GUI_GATE_FIXTURE_PASS text=" + text[0] + " before=" + before + " after=" + after);
    System.out.flush();
    if (args.length == 1 && args[0].equals("--hold")) Thread.sleep(15_000);
    SwingUtilities.invokeAndWait(window::dispose);
    phase("disposed");
    System.exit(0);
  }
}
