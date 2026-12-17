import javax.swing.JButton;
import javax.swing.JFrame;
import javax.swing.JLabel;
import javax.swing.JPanel;
import javax.swing.JTextField;
import java.awt.FlowLayout;

public class Main {
    public static void main(String[] args) {
        javax.swing.SwingUtilities.invokeLater(() -> {
            JFrame frame = new JFrame("Origin GUI smoke");
            JPanel panel = new JPanel(new FlowLayout());
            JTextField input = new JTextField(12);
            JLabel result = new JLabel("Waiting for input");
            JButton apply = new JButton("Apply");
            apply.addActionListener(event -> result.setText("Accepted: " + input.getText()));
            panel.add(input);
            panel.add(apply);
            panel.add(result);
            frame.setContentPane(panel);
            frame.setSize(420, 220);
            frame.setDefaultCloseOperation(JFrame.EXIT_ON_CLOSE);
            frame.setVisible(true);
        });
    }
}
